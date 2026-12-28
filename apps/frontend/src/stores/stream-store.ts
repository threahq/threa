import Dexie, { type Collection } from "dexie"
import { replaceEqualDeep } from "@tanstack/react-query"
import { useLiveQuery } from "dexie-react-hooks"
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { db, sequenceToNum, type CachedEvent, type CachedStream } from "@/db"
import { observeRangeRead } from "@/db/sqlite-mirror/storage-diagnostics"
import type { StreamEvent } from "@threahq/types"
import { getDraftPromotionEvents, releaseDraftPromotionEvents } from "@/lib/draft-promotions"
import { getPerfCapture, NO_CAPTURE } from "@/lib/perf/capture"
import { useLiveWrites } from "@/sync/live-writes-context"
import { trackPendingRead, trackRead } from "./apply-window"
import { getWorkspaceTableRow, subscribeWorkspaceTableRow } from "./workspace-table-registry"

const DEFAULT_IDB_EVENT_LIMIT = 150

export const TIMELINE_TAIL_EVENTS = 200

export function resetStreamStoreCache(): void {}

function readTimelineEvents(collection: Collection<CachedEvent, [string, string]>, kind: "range" | "unsent") {
  const capture = getPerfCapture()
  const startedAt = performance.now()
  const observe = () => {
    if (kind === "range") observeRangeRead(performance.now() - startedAt)
  }
  if (capture === NO_CAPTURE) return collection.toArray().finally(observe)

  capture.count(kind === "range" ? "timeline.rangeReadStarted" : "timeline.unsentReadStarted")
  const stop = capture.time(kind === "range" ? "timeline.rangeRead" : "timeline.unsentRead")
  return collection
    .toArray()
    .then((rows) => {
      capture.mark(kind === "range" ? "timeline.rangeRows" : "timeline.unsentRows", rows.length)
      return rows
    })
    .finally(() => {
      stop()
      observe()
    })
}

export async function loadStreamEvents(
  workspaceId: string,
  streamId: string,
  fromSequenceNum: number | null
): Promise<CachedEvent[]> {
  const hasFloor = fromSequenceNum != null
  const lowerBound: [string, string, number] | [string, string, typeof Dexie.minKey] = hasFloor
    ? [workspaceId, streamId, fromSequenceNum]
    : [workspaceId, streamId, Dexie.minKey]
  const range = db.events
    .where("[workspaceId+streamId+_sequenceNum]")
    .between(lowerBound, [workspaceId, streamId, Dexie.maxKey], true, true)

  const [base, unsentForStream] = await Promise.all([
    readTimelineEvents(hasFloor ? range : range.reverse().limit(DEFAULT_IDB_EVENT_LIMIT), "range"),
    loadUnsentStreamEvents(workspaceId, streamId, fromSequenceNum),
  ])
  if (!hasFloor) base.sort((a, b) => a._sequenceNum - b._sequenceNum)
  if (unsentForStream.length === 0) return base

  const loadedIds = new Set(base.map((e) => e.id))
  const extra = unsentForStream.filter((e) => !loadedIds.has(e.id))
  return orderStreamEvents([...base, ...extra])
}

async function loadUnsentStreamEvents(
  workspaceId: string,
  streamId: string,
  floor: number | null
): Promise<CachedEvent[]> {
  const unsent = await readTimelineEvents(db.events.where("_status").anyOf(["pending", "failed", "editing"]), "unsent")
  return unsent.filter(
    (e) => e.workspaceId === workspaceId && e.streamId === streamId && (floor === null || e._sequenceNum >= floor)
  )
}

export async function loadStreamTail(
  workspaceId: string,
  streamId: string,
  tailFloor: number | null,
  scanFloor: number | null = null
): Promise<CachedEvent[]> {
  if (tailFloor !== null) {
    return await readTimelineEvents(
      db.events
        .where("[workspaceId+streamId+_sequenceNum]")
        .between([workspaceId, streamId, tailFloor], [workspaceId, streamId, Dexie.maxKey], true, true),
      "range"
    )
  }

  const [base, unsentForStream] = await Promise.all([
    readTimelineEvents(
      db.events
        .where("[workspaceId+streamId+_sequenceNum]")
        .between(
          scanFloor === null ? [workspaceId, streamId, Dexie.minKey] : [workspaceId, streamId, scanFloor],
          [workspaceId, streamId, Dexie.maxKey],
          true,
          true
        )
        .reverse()
        .limit(TIMELINE_TAIL_EVENTS),
      "range"
    ),
    loadUnsentStreamEvents(workspaceId, streamId, scanFloor),
  ])
  base.sort((a, b) => a._sequenceNum - b._sequenceNum)
  if (unsentForStream.length === 0) return base

  const loadedIds = new Set(base.map((e) => e.id))
  const extra = unsentForStream.filter((e) => !loadedIds.has(e.id))
  return orderStreamEvents([...base, ...extra])
}

export async function loadStreamPrefix(
  workspaceId: string,
  streamId: string,
  floor: number | null,
  tailFloor: number | null
): Promise<CachedEvent[]> {
  if (tailFloor === null) return await loadStreamEvents(workspaceId, streamId, floor)
  return await readTimelineEvents(
    db.events
      .where("[workspaceId+streamId+_sequenceNum]")
      .between(
        floor === null ? [workspaceId, streamId, Dexie.minKey] : [workspaceId, streamId, floor],
        [workspaceId, streamId, tailFloor],
        true,
        false
      ),
    "range"
  )
}

type OrderableStreamEvent = Pick<CachedEvent, "id" | "sequence" | "createdAt"> &
  Partial<Pick<CachedEvent, "_sequenceNum" | "_anchorSequenceNum" | "_status" | "_preEditStatus" | "payload">>

function echoedOptimisticIds(persisted: OrderableStreamEvent[]): Set<string> {
  const echoed = new Set<string>()
  for (const event of persisted) {
    const payload = event.payload as { clientMessageId?: string; clientCommandId?: string } | undefined
    if (payload?.clientMessageId) echoed.add(payload.clientMessageId)
    if (payload?.clientCommandId) echoed.add(payload.clientCommandId)
  }
  return echoed
}

function eventSequence(event: OrderableStreamEvent): number {
  return event._sequenceNum ?? sequenceToNum(event.sequence)
}

export function isInFlight(event: { _status?: string; _preEditStatus?: string }): boolean {
  if (event._status === "editing") return event._preEditStatus === "pending"
  return event._status === "pending" || event._status === "sent"
}

export function orderStreamEvents<T extends OrderableStreamEvent>(
  events: T[],
  persistedComparator: (leftEvent: T, rightEvent: T) => number = (leftEvent, rightEvent) =>
    eventSequence(leftEvent) - eventSequence(rightEvent)
): T[] {
  const unsent: T[] = []
  const persisted: T[] = []

  for (const event of events) {
    if (event._status != null) unsent.push(event)
    else persisted.push(event)
  }
  const echoed = echoedOptimisticIds(persisted)
  const optimistic = unsent.filter((event) => !echoed.has(event.id))

  const inferredAnchors = new Map<string, number>()
  for (const optimisticEvent of optimistic) {
    if (isInFlight(optimisticEvent) || optimisticEvent._anchorSequenceNum != null || persisted.length === 0) continue
    const optimisticCreatedAt = Date.parse(optimisticEvent.createdAt)
    const inferred = persisted.reduce<number | null>((current, persistedEvent) => {
      if (Date.parse(persistedEvent.createdAt) > optimisticCreatedAt) return current
      return Math.max(current ?? 0, eventSequence(persistedEvent))
    }, null)
    inferredAnchors.set(
      optimisticEvent.id,
      inferred ?? Math.max(0, Math.min(...persisted.map((persistedEvent) => eventSequence(persistedEvent))) - 1)
    )
  }
  const anchor = (event: OrderableStreamEvent) =>
    isInFlight(event)
      ? Number.POSITIVE_INFINITY
      : (event._anchorSequenceNum ?? inferredAnchors.get(event.id) ?? Number.POSITIVE_INFINITY)
  persisted.sort(persistedComparator)
  optimistic.sort(
    (leftEvent, rightEvent) =>
      anchor(leftEvent) - anchor(rightEvent) ||
      eventSequence(leftEvent) - eventSequence(rightEvent) ||
      leftEvent.id.localeCompare(rightEvent.id)
  )

  const optimisticAfterPersistedIndex = new Map<number, T[]>()
  for (const optimisticEvent of optimistic) {
    let afterIndex = -1
    for (let i = 0; i < persisted.length; i++) {
      if (eventSequence(persisted[i]) <= anchor(optimisticEvent)) afterIndex = i
    }
    const slot = optimisticAfterPersistedIndex.get(afterIndex) ?? []
    slot.push(optimisticEvent)
    optimisticAfterPersistedIndex.set(afterIndex, slot)
  }

  const ordered = [...(optimisticAfterPersistedIndex.get(-1) ?? [])]
  for (let i = 0; i < persisted.length; i++) {
    ordered.push(persisted[i], ...(optimisticAfterPersistedIndex.get(i) ?? []))
  }
  return ordered
}

export function unionStreamRanges(prefix: CachedEvent[], tail: CachedEvent[]): CachedEvent[] {
  const combined = prefix.length === 0 ? tail : prefix.concat(tail)
  return combined.some((event) => event._status != null) ? orderStreamEvents(combined) : combined
}

export type StampedStreamEvents = CachedEvent[] & {
  __workspaceId?: string
  __streamId?: string
  __tailFloor?: number | null
}

export function stampStreamEvents(
  events: CachedEvent[],
  workspaceId: string,
  streamId: string | undefined,
  tailFloor: number | null = null
): StampedStreamEvents {
  const stamped = events.slice() as StampedStreamEvents
  stamped.__workspaceId = workspaceId
  if (streamId) stamped.__streamId = streamId
  stamped.__tailFloor = tailFloor
  return stamped
}

export function composeStreamWindow(
  prefix: StampedStreamEvents | undefined,
  tail: StampedStreamEvents | null,
  previousWindow: CachedEvent[] | null
): CachedEvent[] | undefined {
  if (!prefix) return undefined
  const prefixFloor = prefix.__tailFloor ?? null
  if (prefixFloor === null) return prefix
  if (!tail || (tail.__tailFloor ?? null) !== prefixFloor) return previousWindow ?? undefined
  return unionStreamRanges(prefix, tail)
}

interface TailAnchor {
  workspaceId: string
  streamId: string
  tailFloor: number
}

export function useStreamEvents(
  workspaceId: string,
  streamId: string | undefined,
  fromSequenceNum?: number | null
): CachedEvent[] | undefined {
  const floor = fromSequenceNum ?? null
  const bounded = floor !== null

  const [anchor, setAnchor] = useState<TailAnchor | null>(null)
  const latchedFloor =
    bounded && anchor !== null && anchor.workspaceId === workspaceId && anchor.streamId === streamId
      ? anchor.tailFloor
      : null
  const tailFloor = latchedFloor !== null && floor !== null && floor > latchedFloor ? null : latchedFloor
  const tailScanFloor = tailFloor === null ? floor : null

  const writesLanded = useDeferredWritesLanded(streamId)

  const tail = useLiveQuery(() => {
    if (!writesLanded) return undefined
    if (!streamId || !bounded) return stampStreamEvents([], workspaceId, streamId)
    return trackRead(async () => {
      const stopLoad = getPerfCapture().time("timeline.tailLoad")
      const events = await loadStreamTail(workspaceId, streamId, tailFloor, tailScanFloor)
      stopLoad()
      return stampStreamEvents(events, workspaceId, streamId, tailFloor)
    })
  }, [workspaceId, streamId, tailFloor, tailScanFloor, bounded, writesLanded])

  const result = useLiveQuery(() => {
    if (!writesLanded) return undefined
    if (!streamId) return stampStreamEvents([], workspaceId, streamId)
    return trackRead(async () => {
      const capture = getPerfCapture()
      capture.count("liveQuery.rerun")
      const stopLoad = capture.time("liveQuery.load")
      const events = bounded
        ? await loadStreamPrefix(workspaceId, streamId, floor, tailFloor)
        : await loadStreamEvents(workspaceId, streamId, floor)
      stopLoad()
      return stampStreamEvents(events, workspaceId, streamId, bounded ? tailFloor : null)
    })
  }, [workspaceId, streamId, floor, tailFloor, bounded, writesLanded])

  const resultMatches = result?.__workspaceId === workspaceId && result.__streamId === streamId
  const tailMatches = tail?.__workspaceId === workspaceId && tail.__streamId === streamId
  const tailForStream = bounded && streamId && tailMatches ? (tail ?? null) : null

  const oldestPersistedTail =
    bounded && streamId && tailForStream && tailFloor === null
      ? tailForStream.find((event) => event._status == null)
      : undefined

  useEffect(() => {
    if (!bounded || !streamId || !oldestPersistedTail) return
    setAnchor({ workspaceId, streamId, tailFloor: oldestPersistedTail._sequenceNum })
  }, [bounded, workspaceId, streamId, oldestPersistedTail])

  const expectedTailFloor = bounded ? tailFloor : null
  const readsUnsettled =
    !!streamId &&
    (!resultMatches ||
      (result?.__tailFloor ?? null) !== expectedTailFloor ||
      (bounded && (!tailMatches || (tail?.__tailFloor ?? null) !== tailFloor)) ||
      !!oldestPersistedTail)
  useEffect(() => {
    if (!readsUnsettled) return
    return trackPendingRead()
  }, [readsUnsettled])

  const prevRef = useRef<{ workspaceId: string; streamId: string; array: CachedEvent[] } | null>(null)
  const prevArray =
    prevRef.current?.workspaceId === workspaceId && prevRef.current?.streamId === streamId
      ? (prevRef.current?.array ?? null)
      : null

  const union = useMemo(() => composeStreamWindow(result, tailForStream, prevArray), [result, tailForStream, prevArray])

  const resolved = !streamId || (resultMatches && (!bounded || tailMatches))
  const handoff = streamId ? getDraftPromotionEvents(workspaceId, streamId) : null
  const carriesRows = resolved && (union?.length ?? 0) > 0
  useEffect(() => {
    if (streamId && carriesRows && handoff) releaseDraftPromotionEvents(workspaceId, streamId)
  }, [workspaceId, streamId, carriesRows, handoff])

  if (!resolved) return handoff ?? undefined
  if (!union || !streamId) return union
  if (handoff && union.length === 0) return handoff

  const prev = prevRef.current
  const shared = shareEventIdentities(prevArray, union)
  if (shared !== prev?.array) {
    prevRef.current = { workspaceId, streamId, array: shared }
  }
  return shared
}

function useDeferredWritesLanded(streamId: string | undefined): boolean {
  const liveWrites = useLiveWrites()
  const [passedFor, setPassedFor] = useState<string | null>(null)
  const waiting = !!streamId && !!liveWrites && passedFor !== streamId && liveWrites.hasDeferred(streamId)
  if (!waiting && passedFor !== (streamId ?? null)) setPassedFor(streamId ?? null)
  useEffect(() => {
    if (!waiting || !liveWrites || !streamId) return
    let current = true
    void (liveWrites.settle(streamId) ?? Promise.resolve()).then(() => {
      if (current) setPassedFor(streamId)
    })
    return () => {
      current = false
    }
  }, [waiting, liveWrites, streamId])
  return !waiting
}

export function useCurrentEvents(workspaceId: string, fetched: StreamEvent[]): StreamEvent[] {
  const lookup = useLiveQuery(async () => {
    const rows = await trackRead(() => db.events.bulkGet(fetched.map((event) => [workspaceId, event.id])))
    return { askedFor: fetched, rows }
  }, [workspaceId, fetched])
  const sharedRef = useRef<CachedEvent[] | null>(null)
  return useMemo(() => {
    if (!lookup || fetched.length === 0) return fetched
    const rows = shareEventIdentities(
      sharedRef.current,
      lookup.rows.filter((row, i): row is CachedEvent => row?.streamId === lookup.askedFor[i].streamId)
    )
    sharedRef.current = rows
    const rowsById = new Map<string, StreamEvent>(rows.map((row) => [row.id, row as unknown as StreamEvent]))
    const askedForIds = new Set(lookup.askedFor.map((event) => event.id))
    return fetched.flatMap((event) => rowsById.get(event.id) ?? (askedForIds.has(event.id) ? [] : event))
  }, [fetched, lookup])
}

export function shareEventIdentities(prev: CachedEvent[] | null, next: CachedEvent[]): CachedEvent[] {
  if (!prev) return next
  const prevById = new Map(prev.map((row) => [row.id, row]))
  let allSame = prev.length === next.length
  const shared = next.map((row, i) => {
    const old = prevById.get(row.id)
    if (
      old &&
      old._cachedAt === row._cachedAt &&
      old._patchedAt === row._patchedAt &&
      old._status === row._status &&
      old.sequence === row.sequence &&
      old._anchorSequenceNum === row._anchorSequenceNum
    ) {
      if (allSame && prev[i] !== old) allSame = false
      return old
    }
    allSame = false
    return row
  })
  return allSame ? prev : shared
}

export function useStreamFromStore(
  workspaceId: string | undefined,
  streamId: string | undefined
): CachedStream | undefined
export function useStreamFromStore<T extends object>(
  workspaceId: string | undefined,
  streamId: string | undefined,
  pick: (row: CachedStream) => T
): T | undefined
export function useStreamFromStore<T extends object>(
  workspaceId: string | undefined,
  streamId: string | undefined,
  pick?: (row: CachedStream) => T
): CachedStream | T | undefined {
  const pickedRef = useRef<T | null>(null)
  const view = useCallback(
    (row: CachedStream): CachedStream | T => {
      if (!pick) return row
      pickedRef.current = pickedRef.current ? replaceEqualDeep(pickedRef.current, pick(row)) : pick(row)
      return pickedRef.current
    },
    [pick]
  )

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!workspaceId || !streamId) return () => {}
      return subscribeWorkspaceTableRow(workspaceId, "streams", streamId, onStoreChange)
    },
    [workspaceId, streamId]
  )
  const readRow = useCallback(() => {
    const row = workspaceId && streamId ? getWorkspaceTableRow(workspaceId, "streams", streamId) : undefined
    return row && view(row)
  }, [workspaceId, streamId, view])
  return useSyncExternalStore(subscribe, readRow, readRow)
}
