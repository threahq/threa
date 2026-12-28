import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useStreamBootstrap } from "./use-streams"
import { useOptimisticEvents, usePendingMessages, useStreamService } from "@/contexts"
import { useQueryClient, useInfiniteQuery } from "@tanstack/react-query"
import { db, sequenceToNum, type CachedEvent } from "@/db"
import { putEventsBounded, skipNoOpEventRewrites } from "@/db/event-writes"
import { EVENT_PAGE_SIZE } from "@/lib/constants"
import { useCurrentEvents, useStreamEvents } from "@/stores/stream-store"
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

const HOLE_BACKFILL_RETRY_MS = 15_000
const HOLE_BACKFILL_MAX_ATTEMPTS = 3

interface JumpState {
  streamId: string
  events: StreamEvent[]
  hasOlder: boolean
  hasNewer: boolean
  oldestSequence: string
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

export const IDB_SKELETON_DELAY_MS = 200

export interface TimelineLoadStateInput {
  idbResolved: boolean
  hasAnyEvents: boolean
  bootstrapSettled: boolean
  idbResolveTimedOut: boolean
}

export interface TimelineLoadState {
  isLoading: boolean
  isConfirmedEmpty: boolean
}

export function computeTimelineLoadState({
  idbResolved,
  hasAnyEvents,
  bootstrapSettled,
  idbResolveTimedOut,
}: TimelineLoadStateInput): TimelineLoadState {
  if (!idbResolved) {
    return { isLoading: idbResolveTimedOut, isConfirmedEmpty: false }
  }
  if (hasAnyEvents) {
    return { isLoading: false, isConfirmedEmpty: false }
  }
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

export function getRenderableEvents<T extends DisplayableEvent>(events: T[], displayFloor: bigint | null): T[] {
  const filtered = filterEventsForDisplay(events, displayFloor)
  if (filtered.length === 0 && events.length > 0) return events
  return filtered
}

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

const NO_EVENTS: StreamEvent[] = []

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
    if (carrier) {
      await writeSlotCarrier({ database: db, workspaceId, streamId, carrier, mode: "merge", cachedAt: now })
    }
  })
}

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

  const bootstrapSettled = !shouldFetch || bootstrapStatus === "success" || isTerminalBootstrapError(error)
  const streamService = useStreamService()
  const queryClient = useQueryClient()

  const [storedJumpState, setJumpState] = useState<JumpState | null>(null)
  const jumpState = storedJumpState?.streamId === streamId ? storedJumpState : null
  const [liveTailBridge, setLiveTailBridge] = useState<{ streamId: string; events: StreamEvent[] } | null>(null)
  const lastSuppressedErrorKeyRef = useRef<string | null>(null)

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

  const idbFloor = useMemo(() => getDisplayFloor(bootstrapFloor, olderFloor), [bootstrapFloor, olderFloor])
  const idbFloorNum = idbFloor !== null ? Number(idbFloor) : null
  const idbEvents = useStreamEvents(workspaceId, streamId, idbFloorNum)

  const idbResolved = idbEvents !== undefined
  const hasIdbEvents = idbResolved && idbEvents.length > 0
  const suppressBootstrapError = shouldSuppressBootstrapError(error, hasIdbEvents)

  const effectiveEvents: DisplayableEvent[] = getEffectiveEvents(idbResolved, idbEvents ?? [], bootstrap?.events ?? [])
  const optimisticEvents = useOptimisticEvents(streamId)
  const { revokeOptimisticEvent, clearOptimisticEvents } = usePendingMessages()
  const liveCarrier = useMemo(() => {
    const bridged = liveTailBridge?.streamId === streamId ? liveTailBridge.events : []
    return bridged.length > 0 ? [...effectiveEvents, ...bridged] : effectiveEvents
  }, [effectiveEvents, liveTailBridge, streamId])
  const carrier = useBatchedValue(liveCarrier, streamId)
  const unpersistedEvents = useMemo(
    () => getUnpersistedOptimisticEvents(optimisticEvents, carrier),
    [optimisticEvents, carrier]
  )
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

  const cachedWindowFloor = useMemo(() => getCachedWindowFloor(effectiveEvents, EVENT_PAGE_SIZE), [effectiveEvents])
  const displayFloor = useMemo(() => {
    const serverFloor = getDisplayFloor(bootstrapFloor, olderFloor)
    if (serverFloor !== null) return serverFloor
    if (suppressBootstrapError) return null
    return cachedWindowFloor
  }, [bootstrapFloor, olderFloor, suppressBootstrapError, cachedWindowFloor])

  const fetchedRows = useMemo(() => {
    if (!jumpState) return liveTailBridge?.streamId === streamId ? liveTailBridge.events : NO_EVENTS
    const olderEvents = olderData?.pages.flatMap((page) => page.events).filter(Boolean) ?? []
    const newerEvents = newerData?.pages.flatMap((page) => page.events).filter(Boolean) ?? []
    return dedupeAndSort([jumpState.events, olderEvents, newerEvents])
  }, [olderData, newerData, jumpState, liveTailBridge, streamId])
  const fetchedEvents = useCurrentEvents(workspaceId, fetchedRows)

  const liveEvents = useMemo(
    () => getRenderableEvents(effectiveEvents, displayFloor) as unknown as StreamEvent[],
    [effectiveEvents, displayFloor]
  )

  useEffect(() => {
    if (!liveTailBridge || jumpState) return
    const liveIds = new Set(liveEvents.map((event) => event.id))
    const newest = liveTailBridge.events.at(-1)
    const fellBehindLiveWindow =
      bootstrapFloor !== null && newest !== undefined && BigInt(newest.sequence) < bootstrapFloor
    if (
      liveTailBridge.streamId !== streamId ||
      fellBehindLiveWindow ||
      fetchedEvents.every((event) => liveIds.has(event.id))
    ) {
      setLiveTailBridge((current) => (current === liveTailBridge ? null : current))
    }
  }, [liveEvents, fetchedEvents, liveTailBridge, bootstrapFloor, jumpState, streamId])

  const persistedEvents = useMemo(() => {
    if (jumpState) return fetchedEvents
    return fetchedEvents.length === 0 ? liveEvents : dedupeAndSort([fetchedEvents, liveEvents])
  }, [liveEvents, jumpState, fetchedEvents])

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

  const olderPagesFetched = (olderData?.pages.length ?? 0) > 0
  const hasOlderEventsKnown = hasOlderPage || olderPagesFetched || !!jumpState || bootstrap !== undefined
  const hasOlderEvents = useMemo(() => {
    if (hasOlderPage) return true
    if (olderPagesFetched) return false
    if (jumpState) return jumpState.hasOlder
    return bootstrap?.hasOlderEvents ?? false
  }, [hasOlderPage, jumpState, olderPagesFetched, bootstrap?.hasOlderEvents])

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

  const exitJumpMode = useCallback(() => {
    setJumpState(null)
    queryClient.removeQueries({ queryKey: eventKeys.list(workspaceId, streamId) })
    queryClient.removeQueries({ queryKey: eventKeys.newer(workspaceId, streamId) })
  }, [queryClient, workspaceId, streamId])

  useEffect(() => {
    if (!jumpState || hasNewerEvents || isFetchingNewer) return
    setLiveTailBridge({ streamId, events: fetchedRows })
    exitJumpMode()
  }, [jumpState, hasNewerEvents, isFetchingNewer, streamId, fetchedRows, exitJumpMode])

  const jumpGenerationRef = useRef(0)

  const cancelPendingJump = useCallback((expectedGeneration?: number) => {
    if (expectedGeneration !== undefined && expectedGeneration !== jumpGenerationRef.current) return
    jumpGenerationRef.current++
  }, [])

  const currentJumpGeneration = useCallback(() => jumpGenerationRef.current, [])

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

      await cacheToIndexedDB(workspaceId, streamId, result.events, result)
      if (generation !== jumpGenerationRef.current) return "superseded"

      const sorted = sortBySequence([...result.events])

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

      queryClient.removeQueries({ queryKey: eventKeys.list(workspaceId, streamId) })
      queryClient.removeQueries({ queryKey: eventKeys.newer(workspaceId, streamId) })

      return true
    },
    [streamService, workspaceId, streamId, queryClient, exitJumpMode]
  )

  const jumpToEventByDate = useCallback(
    async (isoDate: string): Promise<string | null | "superseded"> => {
      const generation = ++jumpGenerationRef.current
      const result = await streamService.getEventsAroundDate(workspaceId, streamId, isoDate, EVENT_PAGE_SIZE)
      if (generation !== jumpGenerationRef.current) return "superseded"
      if (result.events.length === 0) return null

      await cacheToIndexedDB(workspaceId, streamId, result.events, result)
      if (generation !== jumpGenerationRef.current) return "superseded"

      const sorted = sortBySequence([...result.events])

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

  const latestSequence = useMemo(() => {
    if (!idbEvents || idbEvents.length === 0) return bootstrap?.latestSequence ?? "0"
    return idbEvents[idbEvents.length - 1].sequence
  }, [idbEvents, bootstrap?.latestSequence])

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
