import { useRef, useState, useCallback, useEffect, useLayoutEffect } from "react"
import type { VirtualizerHandle } from "virtua"

const AT_BOTTOM_PX = 32
const JUMP_TO_LATEST_PX = 600
export const USER_SCROLL_GRACE_MS = 300
const SETTLE_STABLE_FRAMES = 3
const SETTLE_DEFER_FAILSAFE_MS = 1500
const SETTLE_AWAIT_TARGET_MAX_MS = 10_000
export const TOUCH_DIRECTION_HYSTERESIS_PX = 8

export const STREAM_COMPOSER_HEIGHT_VAR = "--composer-height"

function readComposerHeight(el: HTMLElement, varName: string): number {
  const raw = getComputedStyle(el).getPropertyValue(varName)
  const px = Number.parseFloat(raw)
  return Number.isFinite(px) ? px : 0
}

export interface ViewportReading {
  first: number
  top: number
  last: number
}

export function readVirtualViewport(
  list: VirtualizerHandle | null,
  scroller: HTMLElement | null
): ViewportReading | null {
  if (!list || !scroller) return null
  const composerHeight = readComposerHeight(scroller, STREAM_COMPOSER_HEIGHT_VAR)
  try {
    const first = list.findItemIndex(list.scrollOffset)
    return {
      first,
      top: list.getItemOffset(first) < list.scrollOffset - 0.5 ? first + 1 : first,
      last: list.findItemIndex(Math.max(list.scrollOffset, list.scrollOffset + list.viewportSize - composerHeight - 1)),
    }
  } catch {
    return null
  }
}

export function scrollByScreen(scroller: HTMLElement | null, direction: -1 | 1): void {
  if (!scroller) return
  const readable = scroller.clientHeight - readComposerHeight(scroller, STREAM_COMPOSER_HEIGHT_VAR)
  scroller.scrollBy({ top: direction * readable * 0.85 })
}

function strandsRowHeight(prev: readonly string[], next: readonly string[]): boolean {
  if (prev.length === next.length) return false
  for (let i = 0; i < Math.min(prev.length, next.length); i++) {
    if (prev[i] === next[i]) return true
  }
  return false
}

interface UseTimelineScrollOptions {
  rowKeys: readonly string[]
  resetKey?: string
  skipInitialScroll?: boolean
  landingPendingRef?: React.RefObject<boolean>
  landingTargetMissingRef?: React.RefObject<boolean>
  isJumpMode?: boolean
  userInteractedAtRef?: React.MutableRefObject<number>
  programmaticScrollAtRef?: React.MutableRefObject<number>
  onDetachedResizeRef?: React.RefObject<(() => void) | null>
  onUserInteractRef?: React.RefObject<(() => void) | null>
  composerHeightVar: string
}

interface UseTimelineScrollReturn {
  listRef: React.RefObject<VirtualizerHandle | null>
  scrollerRef: React.RefObject<HTMLDivElement | null>
  registerScroller: (node: HTMLDivElement | null) => void
  scrollerEl: HTMLDivElement | null
  contentRef: React.RefObject<HTMLDivElement | null>
  shift: boolean
  isScrolledFarFromBottom: boolean
  isInitialSettling: boolean
  isFollowingTailRef: React.MutableRefObject<boolean>
  scrollToBottom: (options?: { force?: boolean; behavior?: ScrollBehavior }) => void
  disableAutoScroll: () => void
  handleScroll: () => void
  resetShiftBaseline: () => void
  holdSettleForRestore: () => void
  revealSettle: () => void
  releaseDeferredReveal: () => void
}

export function useTimelineScroll({
  rowKeys,
  resetKey,
  skipInitialScroll = false,
  isJumpMode = false,
  userInteractedAtRef,
  landingPendingRef,
  landingTargetMissingRef,
  programmaticScrollAtRef,
  onDetachedResizeRef,
  onUserInteractRef,
  composerHeightVar,
}: UseTimelineScrollOptions): UseTimelineScrollReturn {
  const listRef = useRef<VirtualizerHandle>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  const [scrollerEl, setScrollerEl] = useState<HTMLDivElement | null>(null)
  const registerScroller = useCallback((node: HTMLDivElement | null) => {
    scrollerRef.current = node
    setScrollerEl(node)
  }, [])

  const [isScrolledFarFromBottom, setIsScrolledFarFromBottom] = useState(false)

  const [isInitialSettling, setIsInitialSettling] = useState(!skipInitialScroll)
  const isInitialSettlingRef = useRef(isInitialSettling)
  isInitialSettlingRef.current = isInitialSettling

  const isFollowingTailRef = useRef(!skipInitialScroll)

  const prevRowKeysRef = useRef<readonly string[]>([])
  const lastResetKeyRef = useRef(resetKey)
  const didInitialScrollRef = useRef(false)

  const prevScrollTopRef = useRef(0)
  const prevScrollHeightRef = useRef(0)
  const initialSettleRafRef = useRef(0)
  const initialSettleCleanupRef = useRef<((reveal?: boolean, forceReveal?: boolean) => void) | null>(null)
  const deferredRevealRef = useRef(false)
  const deferFailsafeTimerRef = useRef(0)
  const deferGestureCleanupRef = useRef<(() => void) | null>(null)

  const lastGestureScrollDirRef = useRef<"up" | "down" | null>(null)

  const pinUnobservedRef = useRef(false)

  if (lastResetKeyRef.current !== resetKey) {
    lastResetKeyRef.current = resetKey
    prevRowKeysRef.current = []
    prevScrollTopRef.current = 0
    prevScrollHeightRef.current = 0
    didInitialScrollRef.current = false
    lastGestureScrollDirRef.current = null
    pinUnobservedRef.current = false
    isFollowingTailRef.current = !skipInitialScroll
    deferredRevealRef.current = false
    if (deferFailsafeTimerRef.current) {
      window.clearTimeout(deferFailsafeTimerRef.current)
      deferFailsafeTimerRef.current = 0
    }
    deferGestureCleanupRef.current?.()
    setIsInitialSettling(!skipInitialScroll)
  }

  const prevRowKeys = prevRowKeysRef.current
  const itemCount = rowKeys.length
  const prevCount = prevRowKeys.length
  const windowStartHeld = rowKeys[0] === prevRowKeys[0]
  const tailMoved = rowKeys.at(-1) !== prevRowKeys.at(-1)
  let shift = false
  if (itemCount > 0 && prevCount > 0 && !windowStartHeld && !strandsRowHeight(prevRowKeys, rowKeys)) {
    shift = !isFollowingTailRef.current || (itemCount > prevCount && !tailMoved)
  }
  const appendedOneRow = itemCount === prevCount + 1 && windowStartHeld && tailMoved
  const swappedTailInPlace = itemCount === prevCount && windowStartHeld
  const windowChanged = itemCount !== prevCount || tailMoved
  const tailReplaced =
    isFollowingTailRef.current && prevCount > 0 && windowChanged && !appendedOneRow && !swappedTailInPlace
  useLayoutEffect(() => {
    prevRowKeysRef.current = rowKeys
  })

  const pinToBottom = useCallback(() => {
    const el = scrollerRef.current
    if (!el) return
    const before = el.scrollTop
    el.scrollTop = el.scrollHeight
    prevScrollTopRef.current = el.scrollTop
    prevScrollHeightRef.current = el.scrollHeight
    if (el.scrollTop !== before) pinUnobservedRef.current = true
  }, [])

  const smoothToBottomStartedAtRef = useRef(0)

  const scrollToBottom = useCallback(
    (options?: { force?: boolean; behavior?: ScrollBehavior }) => {
      if (!options?.force && !isFollowingTailRef.current) return
      isFollowingTailRef.current = true
      setIsScrolledFarFromBottom(false)
      const el = scrollerRef.current
      if (!el) return
      if (programmaticScrollAtRef) programmaticScrollAtRef.current = performance.now()
      if (options?.behavior === "smooth") {
        smoothToBottomStartedAtRef.current = performance.now()
        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" })
      } else {
        pinToBottom()
      }
    },
    [pinToBottom, programmaticScrollAtRef]
  )

  const disableAutoScroll = useCallback(() => {
    isFollowingTailRef.current = false
  }, [])

  const resetShiftBaseline = useCallback(() => {
    prevRowKeysRef.current = []
  }, [])

  const holdSettleForRestore = useCallback(() => {
    initialSettleCleanupRef.current?.(false)
    if (deferFailsafeTimerRef.current) {
      window.clearTimeout(deferFailsafeTimerRef.current)
      deferFailsafeTimerRef.current = 0
    }
  }, [])

  const clearDeferredReveal = useCallback(() => {
    deferredRevealRef.current = false
    if (deferFailsafeTimerRef.current) {
      window.clearTimeout(deferFailsafeTimerRef.current)
      deferFailsafeTimerRef.current = 0
    }
    deferGestureCleanupRef.current?.()
  }, [])

  const revealSettle = useCallback(() => {
    clearDeferredReveal()
    setIsInitialSettling(false)
  }, [clearDeferredReveal])

  const releaseDeferredReveal = useCallback(() => {
    if (!deferredRevealRef.current) return
    revealSettle()
  }, [revealSettle])

  const settleToBottom = useCallback(
    (maxMs: number) => {
      initialSettleCleanupRef.current?.(false)
      const el = scrollerRef.current
      if (!el) {
        setIsInitialSettling(false)
        return
      }
      const start = performance.now()
      let aborted = false
      let revealed = false
      let lastHeight = -1
      let stableFrames = 0
      const reveal = (force = false) => {
        if (revealed) return
        revealed = true
        if (!force && landingPendingRef?.current) {
          deferredRevealRef.current = true
          if (deferFailsafeTimerRef.current) window.clearTimeout(deferFailsafeTimerRef.current)
          let waitedMs = 0
          const armFailsafe = () => {
            deferFailsafeTimerRef.current = window.setTimeout(() => {
              waitedMs += SETTLE_DEFER_FAILSAFE_MS
              if (landingTargetMissingRef?.current && waitedMs < SETTLE_AWAIT_TARGET_MAX_MS) {
                armFailsafe()
                return
              }
              deferFailsafeTimerRef.current = 0
              deferredRevealRef.current = false
              deferGestureCleanupRef.current?.()
              setIsInitialSettling(false)
            }, SETTLE_DEFER_FAILSAFE_MS)
          }
          armFailsafe()
          const onDeferGesture = () => {
            deferGestureCleanupRef.current?.()
            deferredRevealRef.current = false
            if (deferFailsafeTimerRef.current) {
              window.clearTimeout(deferFailsafeTimerRef.current)
              deferFailsafeTimerRef.current = 0
            }
            setIsInitialSettling(false)
          }
          el.addEventListener("wheel", onDeferGesture, { passive: true })
          el.addEventListener("touchmove", onDeferGesture, { passive: true })
          el.addEventListener("pointerdown", onDeferGesture, { passive: true })
          el.addEventListener("keydown", onDeferGesture)
          deferGestureCleanupRef.current = () => {
            el.removeEventListener("wheel", onDeferGesture)
            el.removeEventListener("touchmove", onDeferGesture)
            el.removeEventListener("pointerdown", onDeferGesture)
            el.removeEventListener("keydown", onDeferGesture)
            deferGestureCleanupRef.current = null
          }
          return
        }
        setIsInitialSettling(false)
      }
      const cleanup = (shouldReveal = true, forceReveal = false) => {
        aborted = true
        if (shouldReveal) reveal(forceReveal)
        if (initialSettleRafRef.current) cancelAnimationFrame(initialSettleRafRef.current)
        initialSettleRafRef.current = 0
        el.removeEventListener("wheel", onGesture)
        el.removeEventListener("touchmove", onGesture)
        el.removeEventListener("pointerdown", onGesture)
        el.removeEventListener("keydown", onGesture)
        initialSettleCleanupRef.current = null
      }
      const onGesture = () => cleanup(true, true)
      initialSettleCleanupRef.current = cleanup
      el.addEventListener("wheel", onGesture, { passive: true })
      el.addEventListener("touchmove", onGesture, { passive: true })
      el.addEventListener("pointerdown", onGesture, { passive: true })
      el.addEventListener("keydown", onGesture)

      const tick = () => {
        if (aborted) return
        pinToBottom()
        const height = el.scrollHeight
        if (height === lastHeight) stableFrames += 1
        else {
          stableFrames = 0
          lastHeight = height
        }
        if (stableFrames >= SETTLE_STABLE_FRAMES || performance.now() - start >= maxMs) {
          cleanup()
          return
        }
        initialSettleRafRef.current = requestAnimationFrame(tick)
      }
      initialSettleRafRef.current = requestAnimationFrame(tick)
    },
    [pinToBottom]
  )

  const handleScroll = useCallback(() => {
    const el = scrollerRef.current
    if (!el) return
    const prevTop = prevScrollTopRef.current
    const prevHeight = prevScrollHeightRef.current
    prevScrollTopRef.current = el.scrollTop
    prevScrollHeightRef.current = el.scrollHeight
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const heightStable = Math.abs(el.scrollHeight - prevHeight) <= 1
    const scrolledUp = el.scrollTop < prevTop - 1 && heightStable && distanceFromBottom > 1
    const now = performance.now()
    const userGestured = now - (userInteractedAtRef?.current ?? 0) < USER_SCROLL_GRACE_MS
    const pinUnobserved = pinUnobservedRef.current
    pinUnobservedRef.current = false
    if (pinUnobserved && scrolledUp && !userGestured && isFollowingTailRef.current && !isJumpMode) {
      pinToBottom()
      pinUnobservedRef.current = false
      return
    }
    if (smoothToBottomStartedAtRef.current) {
      const arrived = distanceFromBottom <= AT_BOTTOM_PX
      if (userGestured || arrived || now - smoothToBottomStartedAtRef.current > 2000) {
        smoothToBottomStartedAtRef.current = 0
        if (arrived && programmaticScrollAtRef) programmaticScrollAtRef.current = now
      } else if (programmaticScrollAtRef) {
        programmaticScrollAtRef.current = now
      }
    }
    if (heightStable && userGestured) {
      if (el.scrollTop > prevTop + 1) lastGestureScrollDirRef.current = "down"
      else if (el.scrollTop < prevTop - 1) lastGestureScrollDirRef.current = "up"
    }
    const gestureIntentUp = lastGestureScrollDirRef.current === "up" && userGestured && distanceFromBottom > 1
    const composerH = readComposerHeight(el, composerHeightVar)
    const atBottom = distanceFromBottom <= AT_BOTTOM_PX + (isInitialSettlingRef.current ? composerH : 0)
    const userScrolledUp = (scrolledUp && userGestured) || gestureIntentUp
    if (atBottom && !userScrolledUp) {
      isFollowingTailRef.current = !isJumpMode
    } else if (scrolledUp || userGestured) {
      isFollowingTailRef.current = false
    }
    setIsScrolledFarFromBottom(!isFollowingTailRef.current && distanceFromBottom > JUMP_TO_LATEST_PX)
  }, [isJumpMode, userInteractedAtRef, programmaticScrollAtRef, composerHeightVar, pinToBottom])

  useLayoutEffect(() => {
    if (skipInitialScroll || didInitialScrollRef.current || itemCount === 0) return
    const el = scrollerRef.current
    if (!el) return
    isFollowingTailRef.current = true
    didInitialScrollRef.current = true
    try {
      listRef.current?.scrollToIndex(itemCount - 1, { align: "end", offset: readComposerHeight(el, composerHeightVar) })
    } catch {}
    pinToBottom()
    settleToBottom(2000)
  }, [itemCount, scrollerEl, skipInitialScroll, resetKey, pinToBottom, settleToBottom, composerHeightVar])

  useLayoutEffect(() => {
    if (!tailReplaced || !didInitialScrollRef.current) return
    const el = scrollerRef.current
    if (!el) return
    try {
      listRef.current?.scrollToIndex(itemCount - 1, { align: "end", offset: readComposerHeight(el, composerHeightVar) })
    } catch {}
    pinToBottom()
  }, [tailReplaced, itemCount, pinToBottom, composerHeightVar])

  useEffect(() => {
    const scroller = scrollerEl
    const content = contentRef.current
    if (!scroller || !content) return

    let pendingRecheck = 0
    const clearPendingRecheck = () => {
      if (pendingRecheck) {
        window.clearTimeout(pendingRecheck)
        pendingRecheck = 0
      }
    }
    const onResize = (entries: ResizeObserverEntry[]) => {
      const el = scrollerRef.current
      if (!el) return
      const hasViewportEntry = entries.some((entry) => entry.target === el)
      if (isFollowingTailRef.current) {
        const elapsedSinceGesture = performance.now() - (userInteractedAtRef?.current ?? 0)
        const userScrolling = elapsedSinceGesture < USER_SCROLL_GRACE_MS
        if (!hasViewportEntry && userScrolling) {
          clearPendingRecheck()
          pendingRecheck = window.setTimeout(
            () => {
              pendingRecheck = 0
              if (isFollowingTailRef.current) pinToBottom()
            },
            Math.max(0, USER_SCROLL_GRACE_MS - elapsedSinceGesture)
          )
          return
        }
        clearPendingRecheck()
        pinToBottom()
        return
      }
      onDetachedResizeRef?.current?.()
    }
    const observer = new ResizeObserver(onResize)
    observer.observe(scroller)
    observer.observe(content)

    let rowObserver: ResizeObserver | null = null
    const observeRows = (nodes: Iterable<Node>) => {
      for (const node of nodes) {
        if (!(node instanceof Element)) continue
        rowObserver ??= new ResizeObserver(onResize)
        rowObserver.observe(node)
      }
    }
    const rowList = content.querySelector(":scope > [data-timeline-rows] > *")
    const rowMutations = new MutationObserver((records) => {
      for (const record of records) {
        observeRows(record.addedNodes)
        record.removedNodes.forEach((node) => node instanceof Element && rowObserver?.unobserve(node))
      }
    })
    if (rowList) {
      observeRows(rowList.children)
      rowMutations.observe(rowList, { childList: true })
    }

    const vv = window.visualViewport
    const pinIfFollowing = () => {
      if (isFollowingTailRef.current) pinToBottom()
    }
    vv?.addEventListener("resize", pinIfFollowing)
    vv?.addEventListener("scroll", pinIfFollowing)

    return () => {
      observer.disconnect()
      rowObserver?.disconnect()
      rowMutations.disconnect()
      clearPendingRecheck()
      vv?.removeEventListener("resize", pinIfFollowing)
      vv?.removeEventListener("scroll", pinIfFollowing)
    }
  }, [resetKey, pinToBottom, scrollerEl])

  useEffect(() => {
    const el = scrollerEl
    if (!el || !userInteractedAtRef) return
    const mark = () => {
      userInteractedAtRef.current = performance.now()
      onUserInteractRef?.current?.()
    }
    let lastTouchY: number | null = null
    const onWheel = (e: WheelEvent) => {
      mark()
      if (e.deltaY > 0) lastGestureScrollDirRef.current = "down"
      else if (e.deltaY < 0) lastGestureScrollDirRef.current = "up"
    }
    const onTouchStart = (e: TouchEvent) => {
      mark()
      lastTouchY = e.touches?.[0]?.clientY ?? null
      lastGestureScrollDirRef.current = null
    }
    const onTouchMove = (e: TouchEvent) => {
      mark()
      const y = e.touches?.[0]?.clientY
      if (y === undefined) return
      if (lastTouchY === null) {
        lastTouchY = y
        return
      }
      if (Math.abs(y - lastTouchY) > TOUCH_DIRECTION_HYSTERESIS_PX) {
        lastGestureScrollDirRef.current = y > lastTouchY ? "up" : "down"
        lastTouchY = y
      }
    }
    el.addEventListener("wheel", onWheel, { passive: true })
    el.addEventListener("touchstart", onTouchStart, { passive: true })
    el.addEventListener("touchmove", onTouchMove, { passive: true })
    el.addEventListener("pointerdown", mark, { passive: true })
    el.addEventListener("keydown", mark)
    return () => {
      el.removeEventListener("wheel", onWheel)
      el.removeEventListener("touchstart", onTouchStart)
      el.removeEventListener("touchmove", onTouchMove)
      el.removeEventListener("pointerdown", mark)
      el.removeEventListener("keydown", mark)
    }
  }, [scrollerEl, userInteractedAtRef, onUserInteractRef])

  useEffect(
    () => () => {
      initialSettleCleanupRef.current?.()
      clearDeferredReveal()
    },
    [clearDeferredReveal]
  )

  return {
    listRef,
    scrollerRef,
    registerScroller,
    scrollerEl,
    contentRef,
    shift,
    isScrolledFarFromBottom,
    isInitialSettling,
    isFollowingTailRef,
    scrollToBottom,
    disableAutoScroll,
    handleScroll,
    resetShiftBaseline,
    holdSettleForRestore,
    revealSettle,
    releaseDeferredReveal,
  }
}
