import { useCallback, useEffect, useMemo, useRef } from "react"
import type { RefObject } from "react"
import type { VirtualizerHandle } from "virtua"
import { attachScrollGestureDirection } from "./scroll-gesture-direction"
import { registerRevealWindow } from "./board-reveal-windows"

const REVEAL_SETTLE_MS = 400
const REVEAL_MAX_MS = 2500
const REVEAL_HELD_MAX_MS = 10_000

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  )
}

interface Options {
  cardRef: RefObject<HTMLDivElement | null>
  scrollerRef?: RefObject<HTMLDivElement | null>
  listRef?: RefObject<VirtualizerHandle | null>
  shouldHoldOpen?: () => boolean
}

export interface BeginRevealOptions {
  mode?: "tap" | "scroll"
  landmark?: HTMLElement | null
}

export function useBoardCardRevealAnchor({ cardRef, scrollerRef, listRef, shouldHoldOpen }: Options): {
  beginReveal: (opts?: BeginRevealOptions) => void
  closeReveal: () => void
} {
  const anchorRef = useRef<number | null>(null)
  const landmarkRef = useRef<HTMLElement | null>(null)
  const shouldHoldOpenRef = useRef(shouldHoldOpen)
  shouldHoldOpenRef.current = shouldHoldOpen
  const armedAtRef = useRef(0)
  const heldRef = useRef(false)
  const scrollTopAtArmRef = useRef(0)
  const injectedRef = useRef(0)
  const settleTimerRef = useRef(0)
  const maxTimerRef = useRef(0)
  const detachGestureRef = useRef<(() => void) | null>(null)

  const measure = useCallback(() => {
    const scroller = scrollerRef?.current
    if (!scroller) return null
    const scrollerTop = scroller.getBoundingClientRect().top
    const landmark = landmarkRef.current
    if (landmark) return landmark.getBoundingClientRect().top - scrollerTop
    const card = cardRef.current
    if (!card) return null
    return card.getBoundingClientRect().bottom - scrollerTop
  }, [cardRef, scrollerRef])

  const close = useCallback(() => {
    anchorRef.current = null
    landmarkRef.current = null
    heldRef.current = false
    scrollTopAtArmRef.current = 0
    injectedRef.current = 0
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current)
      settleTimerRef.current = 0
    }
    if (maxTimerRef.current) {
      clearTimeout(maxTimerRef.current)
      maxTimerRef.current = 0
    }
    detachGestureRef.current?.()
    detachGestureRef.current = null
  }, [])

  const armMaxTimer = useCallback(() => {
    if (maxTimerRef.current) clearTimeout(maxTimerRef.current)
    const remaining = heldRef.current ? armedAtRef.current + REVEAL_HELD_MAX_MS - Date.now() : REVEAL_MAX_MS
    maxTimerRef.current = window.setTimeout(close, Math.max(0, remaining))
  }, [close])

  const onSettle: () => void = useCallback(() => {
    settleTimerRef.current = 0
    if (shouldHoldOpenRef.current?.()) {
      if (!heldRef.current) {
        heldRef.current = true
        armMaxTimer()
      }
      settleTimerRef.current = window.setTimeout(onSettle, REVEAL_SETTLE_MS)
      return
    }
    close()
  }, [close, armMaxTimer])

  const beginReveal = useCallback(
    (opts?: BeginRevealOptions) => {
      const scroller = scrollerRef?.current
      if (!scroller || !listRef?.current) return
      const scrollMode = opts?.mode === "scroll"
      if (anchorRef.current === null) {
        landmarkRef.current = opts?.landmark ?? null
        const anchor = measure()
        if (anchor === null) {
          landmarkRef.current = null
          return
        }
        anchorRef.current = anchor
        scrollTopAtArmRef.current = scroller.scrollTop
        injectedRef.current = 0
        armedAtRef.current = Date.now()
      }
      armMaxTimer()
      detachGestureRef.current?.()
      const detachDirection = attachScrollGestureDirection(scroller, {
        onUp: () => {
          if (!scrollMode) close()
        },
        onDown: close,
      })
      const onKeyGesture = (e: KeyboardEvent) => {
        if (!isEditableTarget(e.target)) close()
      }
      scroller.addEventListener("keydown", onKeyGesture)
      detachGestureRef.current = () => {
        detachDirection()
        scroller.removeEventListener("keydown", onKeyGesture)
      }
    },
    [measure, scrollerRef, listRef, close, armMaxTimer]
  )

  useEffect(() => {
    const card = cardRef.current
    if (!card || typeof ResizeObserver === "undefined") return
    let raf = 0
    const observer = new ResizeObserver(() => {
      if (anchorRef.current === null) return
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const target = anchorRef.current
        const scroller = scrollerRef?.current
        if (target === null || !scroller) return
        const landmark = landmarkRef.current
        if (landmark && !landmark.isConnected) {
          close()
          return
        }
        const after = measure()
        if (after === null) return
        const growth = after - target + (scroller.scrollTop - scrollTopAtArmRef.current)
        const correction = growth - injectedRef.current
        if (Math.abs(correction) > 0.5) {
          const before = scroller.scrollTop
          listRef?.current?.scrollBy(correction)
          injectedRef.current += scroller.scrollTop - before
        }
      })
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current)
      settleTimerRef.current = window.setTimeout(onSettle, REVEAL_SETTLE_MS)
    })
    observer.observe(card)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [cardRef, measure, listRef, scrollerRef, close, onSettle])

  useEffect(() => () => close(), [close])

  useEffect(
    () =>
      scrollerRef ? registerRevealWindow(scrollerRef, { close, isOpen: () => anchorRef.current !== null }) : undefined,
    [scrollerRef, close]
  )

  return useMemo(() => ({ beginReveal, closeReveal: close }), [beginReveal, close])
}
