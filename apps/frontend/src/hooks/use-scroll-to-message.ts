import { useCallback, useEffect, useRef } from "react"
import type { VirtualizerHandle } from "virtua"
import { deepLinkDebug } from "@/components/timeline/deep-link-debug"
import { recordAnchorDebug } from "@/lib/anchor-debug"

export const UNREAD_MARKER_TOP_GAP_PX = 56

const SCROLL_SETTLE_STABLE_TICKS = 3

export function snapshotTopVisibleRow(el: HTMLElement): { id: string; offsetPx: number } | null {
  const sr = el.getBoundingClientRect()
  let starting: { id: string; top: number } | null = null
  let cut: { id: string; top: number } | null = null
  for (const row of el.querySelectorAll<HTMLElement>("[data-message-id], [data-event-id]")) {
    const rr = row.getBoundingClientRect()
    if (rr.bottom <= sr.top + 1 || rr.top >= sr.bottom) continue
    const id = row.dataset.messageId ?? row.dataset.eventId
    if (!id) continue
    if (rr.top < sr.top - 1) cut ??= { id, top: rr.top }
    else if (!starting || rr.top < starting.top) starting = { id, top: rr.top }
  }
  const best = starting ?? cut
  return best ? { id: best.id, offsetPx: Math.round(best.top - sr.top) } : null
}

function snapshotRow(el: HTMLElement, id: string): { id: string; offsetPx: number } | null {
  const escaped = CSS.escape(id)
  const row = el.querySelector<HTMLElement>(`[data-message-id="${escaped}"], [data-event-id="${escaped}"]`)
  return row ? { id, offsetPx: Math.round(row.getBoundingClientRect().top - el.getBoundingClientRect().top) } : null
}

type DetachedHold = {
  id: string
  offsetPx: number
  takenAt: number
  contentTop: number | null
  /** Content height when the hold was taken: a scroll that arrives with a size change is the list reflowing, not the reader. */
  scrollHeightPx: number
}

export function takeHold(el: HTMLElement, row: { id: string; offsetPx: number }): DetachedHold {
  return {
    ...row,
    takenAt: performance.now(),
    contentTop: row.offsetPx + el.scrollTop,
    scrollHeightPx: el.scrollHeight,
  }
}

type HoldReading =
  | { state: "void" }
  | { state: "held" | "reflowed" | "scrolled"; row: { id: string; offsetPx: number } }

export function readHold(el: HTMLElement, hold: DetachedHold, userInteractedAt: number): HoldReading {
  if (userInteractedAt > hold.takenAt) return { state: "void" }
  const row = snapshotRow(el, hold.id)
  if (!row) return { state: "void" }
  if (Math.abs(row.offsetPx - hold.offsetPx) <= 1) return { state: "held", row }
  const scrolled = hold.contentTop !== null && Math.abs(row.offsetPx + el.scrollTop - hold.contentTop) <= 1
  return scrolled ? { state: "scrolled", row } : { state: "reflowed", row }
}

export function isHoldCurrent(el: HTMLElement, hold: DetachedHold | null, userInteractedAt: number): boolean {
  if (!hold) return false
  const { state } = readHold(el, hold, userInteractedAt)
  return state === "held" || state === "reflowed"
}

interface ScrollToMessageOptions {
  align?: "center" | "start"
  topOffsetPx?: number
  onFirstSettle?: () => void
}

interface UseScrollToMessageOptions {
  findIndex: (targetId: string) => number
  findLiveIndex: (targetId: string) => number
  scrollerRef: React.RefObject<HTMLElement | null>
  listRef: React.RefObject<VirtualizerHandle | null>
  disableAutoScroll: () => void
  isFollowingTailRef: React.MutableRefObject<boolean>
  userInteractedAtRef: React.MutableRefObject<number>
  programmaticScrollAtRef: React.MutableRefObject<number>
  onLoopEnd?: () => void
}

interface ScrollToMessageApi {
  scrollToMessage: (targetId: string, opts?: ScrollToMessageOptions) => boolean
  scrollAbortRef: React.MutableRefObject<((reason?: string) => void) | null>
  detachedHoldRef: React.MutableRefObject<DetachedHold | null>
}

export function useScrollToMessage({
  findIndex,
  findLiveIndex,
  scrollerRef,
  listRef,
  disableAutoScroll,
  isFollowingTailRef,
  userInteractedAtRef,
  programmaticScrollAtRef,
  onLoopEnd,
}: UseScrollToMessageOptions): ScrollToMessageApi {
  const scrollRetryTimerRef = useRef<number | null>(null)
  const scrollAbortRef = useRef<((reason?: string) => void) | null>(null)
  const detachedHoldRef = useRef<DetachedHold | null>(null)
  const findLiveIndexRef = useRef(findLiveIndex)
  findLiveIndexRef.current = findLiveIndex
  const onLoopEndRef = useRef(onLoopEnd)
  onLoopEndRef.current = onLoopEnd

  const scrollToMessage = useCallback(
    (targetId: string, opts?: ScrollToMessageOptions) => {
      const align = opts?.align ?? "center"
      const engagedAt = performance.now()
      let settleNotified = false
      let stableTicks = 0
      let everLanded = false
      const notifySettled = (reason: string) => {
        if (settleNotified) return
        settleNotified = true
        const scrollerNow = scrollerRef.current
        const userTookOver = userInteractedAtRef.current > engagedAt
        if (userTookOver) {
          detachedHoldRef.current = null
        } else if (scrollerNow && !isFollowingTailRef.current && everLanded) {
          const snap = snapshotRow(scrollerNow, targetId) ?? snapshotTopVisibleRow(scrollerNow)
          detachedHoldRef.current = snap ? takeHold(scrollerNow, snap) : null
        }
        recordAnchorDebug("settle", {
          reason,
          targetId,
          everLanded,
          userTookOver,
          scrollTop: scrollerNow?.scrollTop,
          scrollHeight: scrollerNow?.scrollHeight,
          rowOffset: scrollerNow ? snapshotRow(scrollerNow, targetId)?.offsetPx : undefined,
        })
        opts?.onFirstSettle?.()
      }
      const topOffsetPx = opts?.topOffsetPx ?? UNREAD_MARKER_TOP_GAP_PX
      if (findIndex(targetId) < 0) {
        deepLinkDebug("scrollToMessage bail: target not a timeline item yet", targetId)
        return false
      }
      if (userInteractedAtRef.current > 0) {
        deepLinkDebug("scrollToMessage bail: user already interacting", targetId)
        return false
      }

      if (scrollRetryTimerRef.current !== null) {
        window.clearTimeout(scrollRetryTimerRef.current)
        scrollRetryTimerRef.current = null
      }
      scrollAbortRef.current?.("superseded")
      scrollAbortRef.current = null

      disableAutoScroll()

      const scroller = scrollerRef.current
      if (!scroller) {
        deepLinkDebug("scrollToMessage bail: scroller not attached yet", targetId)
        return false
      }

      let aborted = false
      const abort = (reason = "abort") => {
        aborted = true
        recordAnchorDebug("abort", {
          reason,
          targetId,
          scrollTop: scroller.scrollTop,
          scrollHeight: scroller.scrollHeight,
        })
        notifySettled(reason)
        if (scrollRetryTimerRef.current !== null) {
          window.clearTimeout(scrollRetryTimerRef.current)
          scrollRetryTimerRef.current = null
        }
        scroller.removeEventListener("wheel", onGesture)
        scroller.removeEventListener("touchmove", onGesture)
        scroller.removeEventListener("keydown", onGesture)
        scrollAbortRef.current = null
        requestAnimationFrame(() => {
          if (scrollAbortRef.current === null) onLoopEndRef.current?.()
        })
      }
      scrollAbortRef.current = abort
      const onGesture = () => abort("gesture")
      scroller.addEventListener("wheel", onGesture, { passive: true })
      scroller.addEventListener("touchmove", onGesture, { passive: true })
      scroller.addEventListener("keydown", onGesture)

      const started = performance.now()
      const MAX_MS = 1200

      const attempt = () => {
        if (aborted) return
        if (userInteractedAtRef.current > 0) {
          abort("gesture")
          return
        }

        const escaped = CSS.escape(targetId)
        const el = scroller.querySelector<HTMLElement>(`[data-message-id="${escaped}"], [data-event-id="${escaped}"]`)
        let delta: number | undefined

        if (el) {
          const sr = scroller.getBoundingClientRect()
          const er = el.getBoundingClientRect()
          const scCenter = (sr.top + sr.bottom) / 2
          const desiredTop = sr.top + topOffsetPx
          delta = align === "start" ? er.top - desiredTop : (er.top + er.bottom) / 2 - scCenter
          const before = scroller.scrollTop
          const reachableTop = Math.max(0, Math.min(before + delta, scroller.scrollHeight - scroller.clientHeight))
          if (Math.abs(reachableTop - before) > 2) {
            programmaticScrollAtRef.current = performance.now()
            scroller.scrollTop = reachableTop
            if (scroller.scrollTop !== before) disableAutoScroll()
            stableTicks = 0
          } else {
            everLanded = true
            if (++stableTicks >= SCROLL_SETTLE_STABLE_TICKS) {
              notifySettled("stable")
            }
          }
        } else {
          stableTicks = 0
          const liveIdx = findLiveIndexRef.current(targetId)
          if (liveIdx >= 0) {
            try {
              programmaticScrollAtRef.current = performance.now()
              listRef.current?.scrollToIndex(
                liveIdx,
                align === "start" ? { align: "start", offset: -topOffsetPx } : { align: "center" }
              )
            } catch {}
          }
        }

        recordAnchorDebug("tick", {
          targetId,
          elapsed: Math.round(performance.now() - started),
          scrollTop: scroller.scrollTop,
          scrollHeight: scroller.scrollHeight,
          delta,
          stableTicks,
          settled: settleNotified,
          inDom: el !== null,
        })

        const elapsed = performance.now() - started
        if (elapsed < MAX_MS) {
          scrollRetryTimerRef.current = window.setTimeout(attempt, 60)
        } else {
          const landed = settleNotified && !isFollowingTailRef.current ? snapshotRow(scroller, targetId) : null
          if (landed) detachedHoldRef.current = takeHold(scroller, landed)
          abort("timeout")
        }
      }
      recordAnchorDebug("engage", { targetId, align, topOffsetPx })
      deepLinkDebug("scrollToMessage: refine loop engaged", targetId)
      attempt()
      return true
    },
    [
      findIndex,
      listRef,
      disableAutoScroll,
      scrollerRef,
      isFollowingTailRef,
      userInteractedAtRef,
      programmaticScrollAtRef,
    ]
  )

  useEffect(() => {
    return () => {
      scrollAbortRef.current?.("unmount")
    }
  }, [])

  return { scrollToMessage, scrollAbortRef, detachedHoldRef }
}
