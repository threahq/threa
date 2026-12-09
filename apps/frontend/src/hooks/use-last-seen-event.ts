import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { READ_BLOCKING_EVENT_TYPES, type StreamEvent } from "@threahq/types"
import { collectRowRects, pickVisibleRows, readViewportBounds, type VisibleRow } from "@/lib/timeline/visible-rows"

export type { VisibleRow }

export interface VisibleRange {
  topId: string
  bottomId: string
}

export function pickVisibleRange(rows: VisibleRow[], viewportTop: number, viewportBottom: number): VisibleRange | null {
  const visible = pickVisibleRows(rows, { top: viewportTop, bottom: viewportBottom })
  if (visible.length === 0) return null
  return { topId: visible[0].id, bottomId: visible[visible.length - 1].id }
}

export function advanceFrontier(frontier: number, topIdx: number, botIdx: number, gateIdx: number): number {
  if (topIdx <= gateIdx && botIdx > frontier) return botIdx
  return frontier
}

export function readGateIndex(events: StreamEvent[], frontier: number): number {
  let idx = frontier + 1
  while (idx < events.length && !READ_BLOCKING_TYPES.has(events[idx].eventType)) idx++
  return idx
}

const READ_BLOCKING_TYPES: ReadonlySet<string> = new Set(READ_BLOCKING_EVENT_TYPES)

export const SWEEP_LINK_MS = 1500

export interface UseLastSeenEventOptions {
  scrollContainerRef: React.RefObject<HTMLElement | null>
  scrollContainerEl?: HTMLElement | null
  contentRef?: React.RefObject<HTMLElement | null>
  events: StreamEvent[]
  streamId: string
  lastReadEventId: string | null | undefined
  lastReadSequence?: bigint | null
  hasOlderEvents?: boolean | null
  enabled: boolean
  programmaticScrollAtRef?: React.RefObject<number>
  sweepOriginRef?: React.RefObject<string | null>
}

interface UseLastSeenEventResult {
  lastSeenEventId: string | undefined
  atLastRow: boolean
  tailVisible: boolean
  unreadAboveViewport: boolean
}

export function useLastSeenEvent({
  scrollContainerRef,
  scrollContainerEl,
  contentRef,
  events,
  streamId,
  lastReadEventId,
  lastReadSequence,
  hasOlderEvents = false,
  enabled,
  programmaticScrollAtRef,
  sweepOriginRef,
}: UseLastSeenEventOptions): UseLastSeenEventResult {
  const [lastSeenEventId, setLastSeenEventId] = useState<string | undefined>(undefined)
  const [atLastRow, setAtLastRow] = useState(false)
  const [tailVisible, setTailVisible] = useState(false)
  const [unreadAboveViewport, setUnreadAboveViewport] = useState(false)

  const indexById = useMemo(() => {
    const m = new Map<string, number>()
    for (let i = 0; i < events.length; i++) {
      if (events[i].eventType === "aside:anchored") continue
      m.set(events[i].id, i)
    }
    return m
  }, [events])
  const indexByIdRef = useRef(indexById)
  indexByIdRef.current = indexById
  const eventsRef = useRef(events)
  eventsRef.current = events

  const { readIndex, readSeq } = useMemo<{ readIndex: number; readSeq: bigint | null }>(() => {
    if (lastReadEventId == null) return { readIndex: -1, readSeq: -1n }
    const byId = indexById.get(lastReadEventId)
    if (byId !== undefined) return { readIndex: byId, readSeq: lastReadSequence ?? BigInt(events[byId].sequence) }
    if (lastReadSequence == null) return { readIndex: -1, readSeq: null }
    let below = -1
    for (const i of indexById.values()) {
      if (BigInt(events[i].sequence) <= lastReadSequence) below = i
    }
    if (below >= 0) return { readIndex: below, readSeq: lastReadSequence }
    return { readIndex: -1, readSeq: hasOlderEvents === false ? lastReadSequence : null }
  }, [lastReadEventId, lastReadSequence, indexById, events, hasOlderEvents])
  const readIndexRef = useRef(readIndex)
  readIndexRef.current = readIndex
  const readSeqRef = useRef(readSeq)
  readSeqRef.current = readSeq

  const frontierRef = useRef(readIndex)

  const pinnedRef = useRef(false)
  const prevReadSeqRef = useRef(readSeq)
  const prevLastReadIdRef = useRef(lastReadEventId)
  const prevStreamIdRef = useRef(streamId)

  const prevScanRef = useRef<{ topId: string; at: number } | null>(null)

  const recompute = useCallback(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const { top: viewportTop, bottom: viewportBottom } = readViewportBounds(el)

    const map = indexByIdRef.current
    const rows = collectRowRects(el, "eventId", (id) => map.has(id))
    if (rows.length === 0) return

    const range = pickVisibleRange(rows, viewportTop, viewportBottom)
    if (!range) return
    const topIdx = map.get(range.topId)
    const botIdx = map.get(range.bottomId)
    if (topIdx === undefined || botIdx === undefined) return
    const lastLoadedIdx = eventsRef.current.length - 1

    const now = performance.now()
    const prevScan = prevScanRef.current
    let effTopIdx = topIdx
    if (prevScan && now - prevScan.at <= SWEEP_LINK_MS && (programmaticScrollAtRef?.current ?? 0) < prevScan.at) {
      const prevTopIdx = map.get(prevScan.topId)
      if (prevTopIdx !== undefined && prevTopIdx < effTopIdx) effTopIdx = prevTopIdx
    }
    prevScanRef.current = { topId: range.topId, at: now }

    if (!pinnedRef.current) {
      if (readIndexRef.current > frontierRef.current) frontierRef.current = readIndexRef.current
      frontierRef.current = advanceFrontier(
        frontierRef.current,
        effTopIdx,
        botIdx,
        readGateIndex(eventsRef.current, frontierRef.current)
      )
    }

    const frontier = frontierRef.current
    const firstUnreadIdx = readGateIndex(eventsRef.current, frontier)
    setAtLastRow(firstUnreadIdx > lastLoadedIdx)
    setTailVisible(readGateIndex(eventsRef.current, botIdx) > lastLoadedIdx)
    setUnreadAboveViewport(firstUnreadIdx <= lastLoadedIdx && firstUnreadIdx < topIdx)
    const pointerResolved = readSeqRef.current != null
    if (pointerResolved && frontier > readIndexRef.current && frontier >= 0) {
      const id = eventsRef.current[frontier]?.id
      if (id) setLastSeenEventId((prev) => (prev === id ? prev : id))
    } else {
      setLastSeenEventId((prev) => (prev === undefined ? prev : undefined))
    }
  }, [scrollContainerRef, programmaticScrollAtRef])

  useEffect(() => {
    frontierRef.current = readIndexRef.current
    prevReadSeqRef.current = readSeqRef.current
    pinnedRef.current = false
    prevScanRef.current = null
    setLastSeenEventId(undefined)
    setAtLastRow(false)
    setTailVisible(false)
    setUnreadAboveViewport(false)
  }, [streamId])

  useEffect(() => {
    if (!enabled) return
    const el = scrollContainerEl ?? scrollContainerRef.current
    const origin = sweepOriginRef?.current ?? null
    if (sweepOriginRef) sweepOriginRef.current = null
    prevScanRef.current = origin ? { topId: origin, at: performance.now() } : null
    let raf = 0
    const schedule = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        recompute()
      })
    }
    const onScroll = () => {
      pinnedRef.current = false
      schedule()
    }
    schedule()
    el?.addEventListener("scroll", onScroll, { passive: true })
    const content = contentRef?.current ?? null
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null
    if (ro) {
      if (el) ro.observe(el)
      if (content && content !== el) ro.observe(content)
    }
    return () => {
      if (raf) cancelAnimationFrame(raf)
      el?.removeEventListener("scroll", onScroll)
      ro?.disconnect()
    }
  }, [enabled, streamId, recompute, scrollContainerRef, scrollContainerEl, contentRef, sweepOriginRef])

  useEffect(() => {
    if (!enabled) return
    const streamChanged = prevStreamIdRef.current !== streamId
    prevStreamIdRef.current = streamId
    if (!streamChanged && lastReadEventId !== prevLastReadIdRef.current) {
      if (readSeqRef.current != null && prevReadSeqRef.current != null) {
        if (readSeqRef.current < prevReadSeqRef.current) {
          frontierRef.current = readIndex
          pinnedRef.current = true
        } else if (readSeqRef.current > prevReadSeqRef.current) {
          pinnedRef.current = false
        }
      }
    }
    if (readSeqRef.current != null) prevReadSeqRef.current = readSeqRef.current
    prevLastReadIdRef.current = lastReadEventId
    const raf = requestAnimationFrame(recompute)
    return () => cancelAnimationFrame(raf)
  }, [enabled, events, streamId, lastReadEventId, readIndex, readSeq, recompute])

  return { lastSeenEventId, atLastRow, tailVisible, unreadAboveViewport }
}
