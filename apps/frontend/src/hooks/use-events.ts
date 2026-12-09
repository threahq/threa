import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useStreamBootstrap } from "./use-streams"
import { useOptimisticEvents, usePendingMessages, useStreamService } from "@/contexts"
import { useQueryClient, useInfiniteQuery } from "@tanstack/react-query"
import { db, sequenceToNum, type CachedEvent } from "@/db"
import { putEventsBounded, skipNoOpEventRewrites } from "@/db/event-writes"
import { EVENT_PAGE_SIZE } from "@/lib/constants"
import { useStreamEvents } from "@/stores/stream-store"
import { useBatchedValue } from "@/stores/apply-window"
import { isTerminalBootstrapError, shouldSuppressBootstrapError } from "@/lib/query-load-state"
import { computeTimelineHoles, holesSignature, type TimelineHole } from "@/sync/contiguity"
import { useOptionalSyncEngine } from "@/sync/sync-engine"
import { writeSlotCarrier } from "@/stores/slot-store"
import type { SlotCarrier } from "@/lib/slots"
import { createStableSelect } from "@/lib/structural-sharing"
import { streamHydrationFallback, type CacheReadableStreamBootstrap } from "@/sync/bootstrap-contract"
import { transactionWithPendingReactions, withPendingReactions } from "@/sync/pending-reactions"
import type { StreamEvent, EventsAroundResponse } from "@threahq/types"

export const eventKeys = {
  all: ["events"] as const,
  list: (workspaceId: string, streamId: string) => [...eventKeys.all, "list", workspaceId, streamId] as const,
  newer: (workspaceId: string, streamId: string) => [...eventKeys.all, "newer", workspaceId, streamId] as const,
}

/** Spacing/cap for re-requesting a backfill while the same holes persist. */
const HOLE_BACKFILL_RETRY_MS = 15_000
const HOLE_BACKFILL_MAX_ATTEMPTS = 3

interface JumpState {
  streamId: string
  events: StreamEvent[]
  hasOlder: boolean
  hasNewer: boolean
  /** Sequence of the oldest event in the jump window — cursor for backward pagination */
  oldestSequence: string
  /** Sequence of the newest event in the jump window — cursor for forward pagination */
  newestSequence: string
}

type SequencedEvent = Pick<StreamEvent, "sequence">
type DisplayableEvent = SequencedEvent & { id?: string; _status?: string | null }
export interface BootstrapFloorState {
  streamId: string
  floor: bigint
  windowVersion: number
}

export function getMinimumSequence(events: Array<Pick<StreamEvent, "sequence">> | null | undefined): bigint | null {
  if (!events || events.length === 0) return null

  let min = BigInt(events[0].sequence)
  for (let i = 1; i < events.length; i++) {
    const seq = BigInt(events[i].sequence)
    if (seq < min) min = seq
  }
  return min
}

/**
 * Grace period before `idbResolved=false` flips the timeline to a skeleton.
 * Short enough that fast resolves don't flash a skeleton; long enough that a
 * stuck resolve never leaves the timeline visibly blank with no indicator.
 *
 * Sibling of `LOADING_DELAY_MS` (300ms) in `coordinated-loading-context.tsx`
 * which governs the initial workspace-level load. This one is shorter because
 * it applies after initial load, on a per-stream switch, where users expect
 * faster feedback. When tuning either, consider both.
 */
export const IDB_SKELETON_DELAY_MS = 200

export interface TimelineLoadStateInput {
  /** `true` once `useLiveQuery` has returned a result stamped with the current streamId. */
  idbResolved: boolean
  /** `true` when either IDB or the cached bootstrap snapshot has something to render. */
  hasAnyEvents: boolean
  /**
   * `true` once the bootstrap query has produced a *definitive* answer for
   * this stream: it succeeded, hit a terminal 403/404, or the caller disabled
   * it (drafts). It is `false` while the bootstrap is pending, fetching, or
   * blocked waiting for the socket to connect.
   *
   * Critical: a disabled / socket-gated bootstrap is NOT an empty stream.
   * Treating "bootstrap not currently loading" as "stream confirmed empty" is
   * what makes a stream with thousands of messages render "No messages yet"
   * after a cold push-notification open. Only the bootstrap's own definitive
   * answer can confirm emptiness; until then an empty IDB stays a skeleton.
   */
  bootstrapSettled: boolean
  /**
   * `true` once IDB has been unresolved for `IDB_SKELETON_DELAY_MS`. Callers
   * pass `false` until the timeout fires so fast stream switches don't flash
   * a skeleton.
   */
  idbResolveTimedOut: boolean
}

export interface TimelineLoadState {
  /** Render a skeleton — we're actively waiting on data. */
  isLoading: boolean
  /** Render "No messages yet" — both data sources confirmed empty. */
  isConfirmedEmpty: boolean
}

/**
 * Decide whether the timeline should render a skeleton, an empty state, or
 * pass through to the virtualized scroll area.
 *
 * Invariant: a blank scroll area is never a terminal state. Either we have
 * events, we're loading (skeleton), or we're confirmed empty (empty state).
 */
export function computeTimelineLoadState({
  idbResolved,
  hasAnyEvents,
  bootstrapSettled,
  idbResolveTimedOut,
}: TimelineLoadStateInput): TimelineLoadState {
  if (!idbResolved) {
    // Grace window: pretend neither loading nor empty so fast stream switches
    // render briefly blank without a skeleton flash. Past the timeout, flip to
    // the skeleton so slow devices don't appear frozen.
    return { isLoading: idbResolveTimedOut, isConfirmedEmpty: false }
  }
  if (hasAnyEvents) {
    return { isLoading: false, isConfirmedEmpty: false }
  }
  // IDB resolved empty. Keep a skeleton until the bootstrap actually answers —
  // a pending / socket-gated bootstrap must never be reported as a confirmed
  // empty stream. Only the bootstrap's definitive answer flips this to the
  // empty state.
  return { isLoading: !bootstrapSettled, isConfirmedEmpty: bootstrapSettled }
}

export function getDisplayFloor(bootstrapFloor: bigint | null, olderFloor: bigint | null): bigint | null {
  if (bootstrapFloor === null) return olderFloor
  if (olderFloor === null) return bootstrapFloor
  return olderFloor < bootstrapFloor ? olderFloor : bootstrapFloor
}

export function getCachedWindowFloor<T extends DisplayableEvent>(events: T[], pageSize: number): bigint | null {
  const persistedEvents = events.filter((event) => event._status !== "pending" && event._status !== "failed")
  if (persistedEvents.length <= pageSize) return null

  const firstVisibleEvent = persistedEvents[persistedEvents.length - pageSize]
  return BigInt(firstVisibleEvent.sequence)
}

export function filterEventsForDisplay<T extends DisplayableEvent>(events: T[], displayFloor: bigint | null): T[] {
  if (displayFloor === null) return events

  return events.filter((event) => {
    if (event._status === "pending" || event._status === "failed") return true
    return BigInt(event.sequence) >= displayFloor
  })
}

/**
 * Offline-first render guarantee: a non-empty local cache must never render as
 * a blank timeline.
 *
 * `displayFloor` exists to trim *pre-session* history so the unread divider
 * and pagination cursors stay correct — it is an optimisation for narrowing
 * the window, never a reason to render nothing. But the floor is derived from
 * the bootstrap's latest page, and a freshly-fetched bootstrap floor can land
 * entirely above a stale cached window before `useLiveQuery` re-emits the
 * bootstrap's own writes (Dexie change-propagation lag; on mobile Safari the
 * change can be missed until the next page-resume). In that gap
 * `filterEventsForDisplay` would strip every cached event, the rendered array
 * goes empty while `hasAnyEvents` (computed from the unfiltered set) stays
 * true, and the timeline commits to a permanent blank scroll area — no
 * skeleton, no empty state — until a hard refresh.
 *
 * The invariant: if IndexedDB has events for this stream, the user sees them.
 * If applying the floor would hide the entire cached set, show the full
 * cached set instead and let the background bootstrap refresh widen/correct
 * the window on its next emit.
 */
export function getRenderableEvents<T extends DisplayableEvent>(events: T[], displayFloor: bigint | null): T[] {
  const filtered = filterEventsForDisplay(events, displayFloor)
  if (filtered.length === 0 && events.length > 0) return events
  return filtered
}

/**
 * Pick the source of events to render in the timeline.
 *
 * IDB is the primary read model — once it has events, it always wins because
 * it carries socket-arrived events and optimistic pending/failed rows that
 * the bootstrap snapshot doesn't.
 *
 * The bootstrap fallback closes a narrow but visible race on cold load: the
 * bootstrap query writes events to IDB inside its queryFn, then resolves and
 * triggers a re-render. `useLiveQuery` only refreshes once Dexie's change
 * notifications propagate, which can land one or more renders later (and on
 * mobile Safari has been observed to miss the change entirely until the next
 * page-resume). Without the fallback, that interim render computes
 * `hasAnyEvents=true` from `bootstrap.events` while the rendered array stays
 * empty — neither the skeleton nor the empty state fires and the user sees
 * a blank scroll area.
 *
 * Falling back to bootstrap is safe specifically because IDB is empty: there
 * are no socket-arrived or pending events to hide. As soon as `useLiveQuery`
 * picks up the bootstrap writes, control flips back to IDB seamlessly.
 */
export function getEffectiveEvents<T extends DisplayableEvent>(
  idbResolved: boolean,
  idbEvents: T[],
  bootstrapEvents: T[]
): T[] {
  if (!idbResolved) return []
  if (idbEvents.length > 0) return idbEvents
  return bootstrapEvents
}

const NO_UNPERSISTED_EVENTS: readonly CachedEvent[] = []

/**
 * The published send rows the persisted read does not carry yet. A row is
 * carried under its own id while it is unsent and under `clientMessageId` or
 * `clientCommandId` once the echo has replaced it.
 */
export function getUnpersistedOptimisticEvents(
  optimisticEvents: readonly CachedEvent[],
  persistedEvents: readonly { id?: string; payload?: unknown }[]
): readonly CachedEvent[] {
  if (optimisticEvents.length === 0) return NO_UNPERSISTED_EVENTS
  const carried = new Set<string>()
  for (const event of persistedEvents) {
    if (event.id) carried.add(event.id)
    const payload = event.payload as { clientMessageId?: string; clientCommandId?: string } | undefined
    if (payload?.clientMessageId) carried.add(payload.clientMessageId)
    if (payload?.clientCommandId) carried.add(payload.clientCommandId)
  }
  const unpersisted = optimisticEvents.filter((event) => !carried.has(event.id))
  return unpersisted.length > 0 ? unpersisted : NO_UNPERSISTED_EVENTS
}

export function getOldestSequence(events: SequencedEvent[] | null | undefined): string | null {
  if (!events || events.length === 0) return null

  let oldest = events[0]
  let oldestValue = BigInt(oldest.sequence)
  for (let i = 1; i < events.length; i++) {
    const value = BigInt(events[i].sequence)
    if (value < oldestValue) {
      oldest = events[i]
      oldestValue = value
    }
  }

  return oldest.sequence
}

export function getNextBootstrapFloorState(
  current: BootstrapFloorState | null,
  streamId: string,
  newFloor: bigint | null,
  windowVersion: number
): { state: BootstrapFloorState | null; floor: bigint | null } {
  let nextCurrent = current

  if (nextCurrent && (nextCurrent.streamId !== streamId || nextCurrent.windowVersion !== windowVersion)) {
    nextCurrent = null
  }

  if (newFloor === null) {
    return { state: nextCurrent, floor: nextCurrent?.floor ?? null }
  }

  if (nextCurrent !== null && nextCurrent.floor < newFloor) {
    return { state: nextCurrent, floor: nextCurrent.floor }
  }

  const nextState = { streamId, floor: newFloor, windowVersion }
  return { state: nextState, floor: newFloor }
}

function sortBySequence(events: StreamEvent[]): StreamEvent[] {
  return [...events].sort((a, b) => {
    const seqA = BigInt(a.sequence)
    const seqB = BigInt(b.sequence)
    if (seqA < seqB) return -1
    if (seqA > seqB) return 1
    return 0
  })
}

function dedupeAndSort(eventArrays: StreamEvent[][]): StreamEvent[] {
  const eventMap = new Map<string, StreamEvent>()
  for (const arr of eventArrays) {
    for (const event of arr) {
      eventMap.set(event.id, event)
    }
  }
  return sortBySequence(Array.from(eventMap.values()))
}

/** Thread-stat fields healed onto an anchor's payload by `thread:updated` /
 *  bootstrap `threadStates`. These fetch paths (`/events` pagination,
 *  `/events/around`) return the anchor UNenriched, so a blind overwrite wipes a
 *  healed card/message (chip vanishes, Discuss reappears). Preserve them. */
const HEALED_THREAD_STAT_KEYS = ["threadId", "replyCount", "threadSummary"] as const

export async function cacheToIndexedDB(
  workspaceId: string,
  streamId: string,
  events: StreamEvent[],
  carrier?: SlotCarrier
) {
  const now = Date.now()
  await transactionWithPendingReactions(db, workspaceId, [db.events, db.slots], async (pending) => {
    if (events.length > 0) {
      const existingRows = await db.events.bulkGet(events.map((e) => [workspaceId, e.id]))
      const existingById = new Map(
        existingRows.filter((row): row is NonNullable<typeof row> => row != null).map((row) => [row.id, row] as const)
      )
      const candidates = events.map((e) => {
        const base = { ...e, workspaceId, _sequenceNum: sequenceToNum(e.sequence), _cachedAt: now }
        const existing = existingById.get(e.id)
        if (!existing) return base
        const existingPayload = existing.payload as Record<string, unknown>
        const healed: Record<string, unknown> = {}
        for (const key of HEALED_THREAD_STAT_KEYS) {
          if (existingPayload[key] !== undefined) healed[key] = existingPayload[key]
        }
        if (Object.keys(healed).length === 0) return base
        return {
          ...base,
          payload: { ...(base.payload as Record<string, unknown>), ...healed },
          _patchedAt: existing._patchedAt,
        }
      })
      await putEventsBounded(
        db.events,
        skipNoOpEventRewrites(
          existingById,
          candidates.map((candidate) => withPendingReactions(candidate, pending))
        )
      )
    }
    // Persist the page's slot carrier alongside its events so pointers in pages
    // older than the bootstrap window hydrate from the store (Amendment A2).
    if (carrier) {
      await writeSlotCarrier({ database: db, workspaceId, streamId, carrier, mode: "merge", cachedAt: now })
    }
  })
}

/** The entry is also rewritten for read state, message counts and presence. */
function pickEventWindow(bootstrap: CacheReadableStreamBootstrap<"events">) {
  return {
    events: bootstrap.events,
    windowVersion: bootstrap.windowVersion,
    hasOlderEvents: bootstrap.hasOlderEvents,
    windowFloor: bootstrap.windowFloor,
    latestSequence: bootstrap.latestSequence,
  }
}

export function useEvents(workspaceId: string, streamId: string, options?: { enabled?: boolean; loadAll?: boolean }) {
  const shouldFetch = options?.enabled ?? true

  // Bootstrap query still drives the fetch lifecycle (loading/error states)
  // and triggers IDB writes via applyStreamBootstrap in its queryFn.
  const selectWindow = useMemo(
    () => streamHydrationFallback(["events"], createStableSelect(pickEventWindow)),
    [workspaceId, streamId]
  )
  const {
    status: bootstrapStatus,
    error,
    data: bootstrap,
  } = useStreamBootstrap(workspaceId, streamId, {
    enabled: shouldFetch,
    select: selectWindow,
  })

  // The bootstrap has a *definitive* answer only when it succeeded, hit a
  // terminal 403/404, or the caller never asked for it (drafts). While it is
  // pending / fetching / blocked on the socket connecting, it has NOT
  // confirmed the stream is empty — an empty IDB must stay a skeleton, not
  // flip to "No messages yet" for a stream that actually has history.
  const bootstrapSettled = !shouldFetch || bootstrapStatus === "success" || isTerminalBootstrapError(error)
  const streamService = useStreamService()
  const queryClient = useQueryClient()

  // Jump-to-message state: when set, replaces bootstrap as the anchor window
  const [storedJumpState, setJumpState] = useState<JumpState | null>(null)
  const jumpState = storedJumpState?.streamId === streamId ? storedJumpState : null
  const [liveTailBridge, setLiveTailBridge] = useState<{ streamId: string; events: StreamEvent[] } | null>(null)
  const lastSuppressedErrorKeyRef = useRef<string | null>(null)

  // Infinite query for older events (backward pagination).
  // enabled: false — never auto-fetches. Triggered exclusively via seed + fetchOlderPage().
  const {
    data: olderData,
    fetchNextPage: fetchOlderPage,
    hasNextPage: hasOlderPage,
    isFetchingNextPage: isFetchingOlder,
  } = useInfiniteQuery({
    queryKey: eventKeys.list(workspaceId, streamId),
    queryFn: async ({ pageParam }) => {
      if (!pageParam) {
        return {
          events: [] as StreamEvent[],
          hasMore: false,
          cursor: undefined,
        }
      }
      const result = await streamService.getEvents(workspaceId, streamId, {
        before: pageParam,
        limit: EVENT_PAGE_SIZE,
      })
      // Write fetched events + slot carrier to IDB — available via useStreamEvents / useStreamSlots
      await cacheToIndexedDB(workspaceId, streamId, result.events, result)
      return {
        events: result.events,
        hasMore: result.events.length === EVENT_PAGE_SIZE,
        cursor: undefined,
      }
    },
    getNextPageParam: (lastPage) => {
      if (!lastPage.hasMore) return undefined
      if (lastPage.events.length === 0) return lastPage.cursor
      return lastPage.events[0].sequence
    },
    initialPageParam: undefined as string | undefined,
    enabled: false,
  })

  // Infinite query for newer events (forward pagination, only active in jump-to mode).
  const {
    data: newerData,
    fetchNextPage: fetchNewerPage,
    hasNextPage: hasNewerPage,
    isFetchingNextPage: isFetchingNewer,
  } = useInfiniteQuery({
    queryKey: eventKeys.newer(workspaceId, streamId),
    queryFn: async ({ pageParam }) => {
      if (!pageParam) {
        return {
          events: [] as StreamEvent[],
          hasMore: false,
          cursor: undefined,
        }
      }
      const result = await streamService.getEvents(workspaceId, streamId, {
        after: pageParam,
        limit: EVENT_PAGE_SIZE,
      })
      await cacheToIndexedDB(workspaceId, streamId, result.events, result)
      return {
        events: result.events,
        hasMore: result.events.length === EVENT_PAGE_SIZE,
        cursor: undefined,
      }
    },
    getNextPageParam: (lastPage) => {
      if (!lastPage.hasMore) return undefined
      if (lastPage.events.length === 0) return lastPage.cursor
      return lastPage.events[lastPage.events.length - 1].sequence
    },
    initialPageParam: undefined as string | undefined,
    enabled: false,
  })

  // The bootstrap's oldest event sequence defines the lower bound of the
  // display window. Events older than this are from previous sessions and
  // should not be shown (they'd break unread divider positioning and cause
  // stale data to appear). Events at or newer than this bound include:
  // - All bootstrap events
  // - Socket events that arrived during or after bootstrap (INV-53 guarantee)
  // - Pending/failed optimistic events (regardless of sequence)
  //
  // The floor must never jump upward on re-fetches (e.g. after socket reconnect).
  // A higher floor would hide events already visible in IDB from the current
  // session — the events are valid, just below the latest bootstrap page.
  //
  // NOTE: The ref mutation inside useMemo is intentional. Moving it to useEffect
  // would introduce a one-render lag where the higher floor is applied before the
  // ratchet corrects it, causing a visible flash of hidden messages. The mutation
  // is idempotent for identical inputs so strict-mode double-invocation is safe.
  const bootstrapFloorRef = useRef<BootstrapFloorState | null>(null)
  const bootstrapFloor = useMemo(() => {
    const next = getNextBootstrapFloorState(
      bootstrapFloorRef.current,
      streamId,
      bootstrap?.windowFloor != null ? BigInt(bootstrap.windowFloor) : null,
      bootstrap?.windowVersion ?? 0
    )
    bootstrapFloorRef.current = next.state
    return next.floor
  }, [bootstrap?.windowFloor, bootstrap?.windowVersion, streamId])

  const olderFloor = useMemo(() => {
    const olderEvents = olderData?.pages.flatMap((page) => page.events).filter(Boolean) ?? []
    return getMinimumSequence(olderEvents)
  }, [olderData])

  // Primary data source: IndexedDB via useLiveQuery.
  // When a server-derived floor is known (bootstrap + older pagination),
  // pass it as the IDB lower bound so paginated older events are included
  // in the query results instead of being cut off by a fixed count limit.
  // When no floor is known (pre-bootstrap), IDB falls back to a count-based
  // cap for bounded initial load.
  const idbFloor = useMemo(() => getDisplayFloor(bootstrapFloor, olderFloor), [bootstrapFloor, olderFloor])
  const idbFloorNum = idbFloor !== null ? Number(idbFloor) : null
  const idbEvents = useStreamEvents(workspaceId, streamId, idbFloorNum)

  const idbResolved = idbEvents !== undefined
  const hasIdbEvents = idbResolved && idbEvents.length > 0
  const suppressBootstrapError = shouldSuppressBootstrapError(error, hasIdbEvents)

  // IDB is the primary read model. When useLiveQuery resolves with content,
  // we always use it — it carries socket-arrived events and optimistic
  // pending/failed rows the bootstrap snapshot doesn't. The bootstrap-events
  // fallback only fires when IDB is genuinely empty, closing the cold-load
  // race where bootstrap has finished but Dexie change events haven't yet
  // propagated to useLiveQuery (see getEffectiveEvents docstring).
  const effectiveEvents: DisplayableEvent[] = getEffectiveEvents(idbResolved, idbEvents ?? [], bootstrap?.events ?? [])
  const optimisticEvents = useOptimisticEvents(streamId)
  const { revokeOptimisticEvent, clearOptimisticEvents } = usePendingMessages()
  // Carried against the held rows (the hold at the output below), not the live
  // read: an echo landing under an open apply window replaces its published row
  // in the render the window releases, never a render earlier.
  const liveCarrier = useMemo(() => {
    const bridged = liveTailBridge?.streamId === streamId ? liveTailBridge.events : []
    return bridged.length > 0 ? [...effectiveEvents, ...bridged] : effectiveEvents
  }, [effectiveEvents, liveTailBridge, streamId])
  const carrier = useBatchedValue(liveCarrier, streamId)
  const unpersistedEvents = useMemo(
    () => getUnpersistedOptimisticEvents(optimisticEvents, carrier),
    [optimisticEvents, carrier]
  )
  // A carried row is revoked for good: left published, it would come back as a
  // second copy once the persisted one scrolls out of the read window.
  useEffect(() => {
    for (const event of optimisticEvents) {
      if (!unpersistedEvents.includes(event)) revokeOptimisticEvent(event.id)
    }
  }, [optimisticEvents, unpersistedEvents, revokeOptimisticEvent])
  useEffect(() => () => clearOptimisticEvents(streamId), [streamId, clearOptimisticEvents])
  const hasAnyEvents =
    effectiveEvents.length > 0 ||
    unpersistedEvents.length > 0 ||
    (liveTailBridge?.streamId === streamId && liveTailBridge.events.length > 0)

  useEffect(() => {
    if (!liveTailBridge) return
    if (liveTailBridge.streamId !== streamId) {
      setLiveTailBridge((current) => (current === liveTailBridge ? null : current))
      return
    }
    const persistedIds = new Set(effectiveEvents.map((event) => event.id))
    if (liveTailBridge.events.every((event) => persistedIds.has(event.id))) {
      setLiveTailBridge((current) => (current === liveTailBridge ? null : current))
    }
  }, [effectiveEvents, liveTailBridge, streamId])

  const cachedWindowFloor = useMemo(() => getCachedWindowFloor(effectiveEvents, EVENT_PAGE_SIZE), [effectiveEvents])
  const displayFloor = useMemo(() => {
    const serverFloor = getDisplayFloor(bootstrapFloor, olderFloor)
    if (serverFloor !== null) return serverFloor
    if (suppressBootstrapError) return null
    return cachedWindowFloor
  }, [bootstrapFloor, olderFloor, suppressBootstrapError, cachedWindowFloor])

  // Combine all event sources.
  // In jump mode: use jump window + paginated older/newer events.
  // In normal mode: filter IDB/bootstrap events to display window.
  const persistedEvents = useMemo(() => {
    if (jumpState) {
      const olderEvents = olderData?.pages.flatMap((page) => page.events).filter(Boolean) ?? []
      const newerEvents = newerData?.pages.flatMap((page) => page.events).filter(Boolean) ?? []
      return dedupeAndSort([jumpState.events, olderEvents, newerEvents])
    }

    // Before bootstrap resolves, show only a bootstrap-sized cached window so
    // users cannot scroll into extra cached history that later disappears when
    // the bootstrap floor arrives. If bootstrap fails and we fall back to the
    // local cache, widen back out to the full cached timeline. The floor must
    // never hide the entire cached set — a non-empty IDB always renders
    // something (see getRenderableEvents).
    const liveEvents = getRenderableEvents(effectiveEvents, displayFloor) as unknown as StreamEvent[]
    return !liveTailBridge || liveTailBridge.streamId !== streamId
      ? liveEvents
      : dedupeAndSort([liveTailBridge.events, liveEvents])
  }, [effectiveEvents, olderData, newerData, jumpState, displayFloor, liveTailBridge, streamId])

  // Contiguity gate (INV-61): detect holes in the broadcast chain of the
  // rendered window. Each hole renders as an in-place loading placeholder
  // (see injectGapItems in event-list) and is backfilled via the engine's
  // single-flighted gap fetch, so the missed message resolves the
  // placeholder where it belongs instead of popping in above rows already
  // on screen. Jump mode is exempt — its window is a single contiguous
  // server response, and holes against the live tail are expected there.
  const syncEngine = useOptionalSyncEngine()
  const holes = useMemo<TimelineHole[]>(
    () => (jumpState ? [] : computeTimelineHoles(persistedEvents)),
    [persistedEvents, jumpState]
  )
  const holesKey = holesSignature(holes)
  const holesRef = useRef(holes)
  holesRef.current = holes

  useEffect(() => {
    if (!syncEngine || holesKey === "") return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempt = 0

    // Re-request a few times while the SAME holes persist (transient fetch
    // failures, server lag), then leave the placeholder to the next
    // reconnect/navigation refresh. A filled hole changes holesKey, which
    // cancels the retry chain via cleanup.
    const request = () => {
      if (cancelled) return
      attempt++
      for (const hole of holesRef.current) {
        void syncEngine.backfillStreamGap(streamId, hole.afterSequence)
      }
      if (attempt < HOLE_BACKFILL_MAX_ATTEMPTS) {
        timer = setTimeout(request, HOLE_BACKFILL_RETRY_MS)
      }
    }
    request()

    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [holesKey, syncEngine, streamId])

  // When IDB has been unresolved long enough that a user would notice, flip
  // the timeline to the skeleton instead of leaving it blank. Fast switches
  // clear the timer before it fires, so the flicker-free path is preserved
  // for the common case.
  const [idbResolveTimedOut, setIdbResolveTimedOut] = useState(false)
  useEffect(() => {
    if (idbResolved) {
      setIdbResolveTimedOut(false)
      return
    }
    const timer = setTimeout(() => setIdbResolveTimedOut(true), IDB_SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [idbResolved])

  const { isLoading, isConfirmedEmpty } = computeTimelineLoadState({
    idbResolved,
    hasAnyEvents,
    bootstrapSettled,
    idbResolveTimedOut,
  })

  useEffect(() => {
    if (!import.meta.env.DEV || !suppressBootstrapError || !error) return
    const key = `${streamId}:${error.message}`
    if (lastSuppressedErrorKeyRef.current === key) return
    lastSuppressedErrorKeyRef.current = key
    console.warn(`[useEvents] Suppressing bootstrap error for ${streamId} because local timeline data exists`, error)
  }, [suppressBootstrapError, error, streamId])

  // Determine if older events exist. Before the bootstrap answers (or a jump /
  // older page does) the value is a placeholder, so `hasOlderEventsKnown` lets a
  // consumer tell "none" from "not yet".
  const olderPagesFetched = (olderData?.pages.length ?? 0) > 0
  const hasOlderEventsKnown = hasOlderPage || olderPagesFetched || !!jumpState || bootstrap !== undefined
  const hasOlderEvents = useMemo(() => {
    if (hasOlderPage) return true
    if (olderPagesFetched) return false
    if (jumpState) return jumpState.hasOlder
    return bootstrap?.hasOlderEvents ?? false
  }, [hasOlderPage, jumpState, olderPagesFetched, bootstrap?.hasOlderEvents])

  // Determine if newer events exist (only in jump mode).
  const hasNewerEvents = useMemo(() => {
    if (!jumpState) return false
    if (hasNewerPage) return true
    const hasRunQuery = (newerData?.pages.length ?? 0) > 0
    if (hasRunQuery) return false
    return jumpState.hasNewer
  }, [jumpState, hasNewerPage, newerData?.pages.length])

  const fetchOlderEvents = useCallback(() => {
    if (isFetchingOlder || (olderPagesFetched && !hasOlderPage)) return false

    if (hasOlderPage) {
      void fetchOlderPage()
      return true
    }

    // Seed with a cursor-only page, then fetch immediately.
    const oldestSequence = getOldestSequence(jumpState ? jumpState.events : persistedEvents)
    if (!oldestSequence) return false
    queryClient.setQueryData(eventKeys.list(workspaceId, streamId), {
      pages: [{ events: [], hasMore: true, cursor: oldestSequence }],
      pageParams: [undefined],
    })
    void fetchOlderPage()
    return true
  }, [
    isFetchingOlder,
    olderPagesFetched,
    hasOlderPage,
    jumpState,
    persistedEvents,
    queryClient,
    workspaceId,
    streamId,
    fetchOlderPage,
  ])

  // Auto-load all older events on mount when loadAll is true (e.g. thread panels)
  const loadAll = options?.loadAll ?? false
  useEffect(() => {
    if (!loadAll || !hasOlderEvents || isFetchingOlder) return
    fetchOlderEvents()
  }, [loadAll, hasOlderEvents, isFetchingOlder, fetchOlderEvents])

  const fetchNewerEvents = useCallback(() => {
    if (!jumpState || isFetchingNewer) return false

    if (hasNewerPage) {
      void fetchNewerPage()
      return true
    }

    queryClient.setQueryData(eventKeys.newer(workspaceId, streamId), {
      pages: [{ events: [], hasMore: true, cursor: jumpState.newestSequence }],
      pageParams: [undefined],
    })
    void fetchNewerPage()
    return true
  }, [jumpState, isFetchingNewer, hasNewerPage, queryClient, workspaceId, streamId, fetchNewerPage])

  /** Exit jump mode and return to live tail (latest messages from IDB). */
  const exitJumpMode = useCallback(() => {
    setJumpState(null)
    queryClient.removeQueries({ queryKey: eventKeys.list(workspaceId, streamId) })
    queryClient.removeQueries({ queryKey: eventKeys.newer(workspaceId, streamId) })
  }, [queryClient, workspaceId, streamId])

  // Generation counter for jump requests. A jump that resolves after a newer
  // jump has started (or after cancelPendingJump) must not mutate window
  // state: a stale exitJumpMode() would snap an already-landed newer window
  // back to the live tail, and a stale setJumpState would resurrect an
  // abandoned window. The fetches have no cancellation, so out-of-order
  // resolution is routine under rapid result cycling.
  const jumpGenerationRef = useRef(0)

  /**
   * Invalidate an in-flight jump so its resolution can't mutate window state.
   * With `expectedGeneration` (from `currentJumpGeneration()` right after the
   * jump call), the cancel is ownership-checked: it no-ops when a newer jump
   * has already claimed the generation — cancelling unconditionally there
   * would kill the *newer* navigation, not the caller's own stale one. Omit
   * the argument only for actions that mean "abandon whatever is in flight"
   * (stream switch, jump-to-latest, an explicit in-window navigation).
   */
  const cancelPendingJump = useCallback((expectedGeneration?: number) => {
    if (expectedGeneration !== undefined && expectedGeneration !== jumpGenerationRef.current) return
    jumpGenerationRef.current++
  }, [])

  /**
   * The generation of the most recently started jump. A jump function bumps
   * the generation synchronously before its first await, so reading this
   * immediately after calling `jumpToEvent`/`jumpToEventByDate` yields the
   * generation that call claimed — the token for an ownership-checked cancel.
   */
  const currentJumpGeneration = useCallback(() => jumpGenerationRef.current, [])

  /**
   * Jump to a specific event (e.g. from search or push notification deep link).
   * Loads events around it and switches to bidirectional pagination mode.
   */
  const jumpToEvent = useCallback(
    async (targetMessageId: string): Promise<boolean | "superseded"> => {
      const generation = ++jumpGenerationRef.current
      const result: EventsAroundResponse = await streamService.getEventsAround(
        workspaceId,
        streamId,
        targetMessageId,
        EVENT_PAGE_SIZE
      )
      if (generation !== jumpGenerationRef.current) return "superseded"
      if (result.events.length === 0) return false

      // Write to IDB so they persist across sessions
      await cacheToIndexedDB(workspaceId, streamId, result.events, result)
      if (generation !== jumpGenerationRef.current) return "superseded"

      const sorted = sortBySequence([...result.events])

      // A tail target should stay in the normal live view, but do not rely on
      // the IndexedDB live query noticing this write before rendering it. Some
      // mobile engines miss that invalidation until a reload.
      if (!result.hasNewer) {
        setLiveTailBridge({ streamId, events: sorted })
        exitJumpMode()
        return true
      }

      setJumpState({
        streamId,
        events: sorted,
        hasOlder: result.hasOlder,
        hasNewer: result.hasNewer,
        oldestSequence: sorted[0].sequence,
        newestSequence: sorted[sorted.length - 1].sequence,
      })

      // Reset pagination caches for this stream
      queryClient.removeQueries({ queryKey: eventKeys.list(workspaceId, streamId) })
      queryClient.removeQueries({ queryKey: eventKeys.newer(workspaceId, streamId) })

      return true
    },
    [streamService, workspaceId, streamId, queryClient, exitJumpMode]
  )

  /**
   * Jump to a calendar date: load events around the first message on/after the
   * instant (else the last message before it) and switch to bidirectional
   * pagination. Returns the `anchorMessageId` the caller should scroll to, or
   * null when the stream has no messages.
   */
  const jumpToEventByDate = useCallback(
    async (isoDate: string): Promise<string | null | "superseded"> => {
      const generation = ++jumpGenerationRef.current
      const result = await streamService.getEventsAroundDate(workspaceId, streamId, isoDate, EVENT_PAGE_SIZE)
      if (generation !== jumpGenerationRef.current) return "superseded"
      if (result.events.length === 0) return null

      await cacheToIndexedDB(workspaceId, streamId, result.events, result)
      if (generation !== jumpGenerationRef.current) return "superseded"

      const sorted = sortBySequence([...result.events])

      // Keep the fetched tail window renderable until the IndexedDB observer
      // confirms its write, for the same reason as the message-id jump above.
      if (!result.hasNewer) {
        setLiveTailBridge({ streamId, events: sorted })
        exitJumpMode()
        return result.anchorMessageId
      }

      setJumpState({
        streamId,
        events: sorted,
        hasOlder: result.hasOlder,
        hasNewer: result.hasNewer,
        oldestSequence: sorted[0].sequence,
        newestSequence: sorted[sorted.length - 1].sequence,
      })

      queryClient.removeQueries({ queryKey: eventKeys.list(workspaceId, streamId) })
      queryClient.removeQueries({ queryKey: eventKeys.newer(workspaceId, streamId) })

      return result.anchorMessageId
    },
    [streamService, workspaceId, streamId, queryClient, exitJumpMode]
  )

  // Latest sequence from IDB events
  const latestSequence = useMemo(() => {
    if (!idbEvents || idbEvents.length === 0) return bootstrap?.latestSequence ?? "0"
    return idbEvents[idbEvents.length - 1].sequence
  }, [idbEvents, bootstrap?.latestSequence])

  // The window is held at the output, not at the bootstrap: the floor keeps
  // flowing so the IndexedDB re-reads a sweep triggers start inside the window,
  // and the timeline releases its old window in the same render as the sidebar.
  // Every rendered flag is held together with the rows: an error banner, a
  // fetch spinner or the jump-mode chrome flipping mid-window is a third state.
  const held = useBatchedValue(
    useMemo(
      () => ({
        events: persistedEvents,
        holes,
        isLoading,
        isConfirmedEmpty,
        isResolved: idbResolved,
        hasOlderEvents,
        hasOlderEventsKnown,
        latestSequence,
        error: suppressBootstrapError ? null : error,
        isFetchingOlder,
        hasNewerEvents,
        isFetchingNewer,
        isJumpMode: !!jumpState,
      }),
      [
        persistedEvents,
        holes,
        isLoading,
        isConfirmedEmpty,
        idbResolved,
        hasOlderEvents,
        hasOlderEventsKnown,
        latestSequence,
        suppressBootstrapError,
        error,
        isFetchingOlder,
        hasNewerEvents,
        isFetchingNewer,
        jumpState,
      ]
    ),
    streamId
  )

  // In-flight sends sit at the tail (orderStreamEvents), so a row published
  // ahead of its write is appended where the persisted copy will read. Appended
  // after the hold, so outside jump mode a send is not held behind a sync apply.
  const events = useMemo(() => {
    if (held.isJumpMode || unpersistedEvents.length === 0) return held.events
    return [...held.events, ...(unpersistedEvents as unknown as StreamEvent[])]
  }, [held.events, held.isJumpMode, unpersistedEvents])

  return {
    ...held,
    events,
    fetchOlderEvents,
    fetchNewerEvents,
    jumpToEvent,
    jumpToEventByDate,
    exitJumpMode,
    cancelPendingJump,
    currentJumpGeneration,
  }
}
