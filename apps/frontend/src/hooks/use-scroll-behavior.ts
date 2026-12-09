import { useRef, useState, useEffect, useLayoutEffect, useCallback, type RefObject } from "react"
import { EVENT_PAGE_SIZE, SCROLL_FETCH_RATIO } from "@/lib/constants"
import { TOUCH_DIRECTION_HYSTERESIS_PX, USER_SCROLL_GRACE_MS } from "./use-timeline-scroll"

const JUMP_TO_LATEST_ITEM_THRESHOLD = 10

function scrolledUpRecently(userScrollUpAt: RefObject<number>): boolean {
  return performance.now() - userScrollUpAt.current < USER_SCROLL_GRACE_MS
}

function supportsScrollAnchoring(): boolean {
  return typeof CSS !== "undefined" && CSS.supports?.("overflow-anchor", "auto") === true
}

interface UseScrollBehaviorOptions {
  isLoading: boolean
  itemCount: number
  onScrollNearTop?: () => boolean
  onScrollNearBottom?: () => boolean
  isFetchingOlder?: boolean
  isFetchingNewer?: boolean
  bottomThreshold?: number
  triggerItemCount?: number
  resetKey?: string
  skipInitialScroll?: boolean
  content?: HTMLElement | null
  firstItemKey?: string
}

interface UseScrollBehaviorReturn {
  scrollContainerRef: RefObject<HTMLDivElement | null>
  handleScroll: () => void
  isScrolledFarFromBottom: boolean
  scrollToBottom: (options?: { behavior?: ScrollBehavior; force?: boolean }) => void
  disableAutoScroll: () => void
}

export function useScrollBehavior({
  isLoading,
  itemCount,
  onScrollNearTop,
  onScrollNearBottom,
  isFetchingOlder = false,
  isFetchingNewer = false,
  bottomThreshold = 100,
  triggerItemCount = Math.floor(EVENT_PAGE_SIZE * SCROLL_FETCH_RATIO),
  resetKey,
  skipInitialScroll = false,
  content,
  firstItemKey,
}: UseScrollBehaviorOptions): UseScrollBehaviorReturn {
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const shouldAutoScroll = useRef(true)
  const [isScrolledFarFromBottom, setIsScrolledFarFromBottom] = useState(false)
  const prevItemCount = useRef(0)
  const prevFirstItemKey = useRef<string | undefined>(undefined)
  const prevGeometry = useRef<{ scrollTop: number; scrollHeight: number; distanceFromBottom: number } | null>(null)
  const prevIsFetchingOlder = useRef(false)
  const prevIsFetchingNewer = useRef(false)
  const olderFetchScheduled = useRef(false)
  const newerFetchScheduled = useRef(false)
  const isForceScrolling = useRef(false)
  const lastProgrammaticScrollAt = useRef(0)
  const pinnedScrollTop = useRef<number | null>(null)
  const userScrollUpAt = useRef(0)
  const skipInitialScrollRef = useRef(skipInitialScroll)
  skipInitialScrollRef.current = skipInitialScroll

  useLayoutEffect(() => {
    shouldAutoScroll.current = !skipInitialScrollRef.current
    prevItemCount.current = 0
    prevFirstItemKey.current = undefined
    prevGeometry.current = null
    prevIsFetchingOlder.current = false
    prevIsFetchingNewer.current = false
    olderFetchScheduled.current = false
    newerFetchScheduled.current = false
    lastProgrammaticScrollAt.current = 0
    pinnedScrollTop.current = null
    userScrollUpAt.current = 0
    setIsScrolledFarFromBottom(false)
  }, [resetKey])

  const scrollToBottom = useCallback((options?: { behavior?: ScrollBehavior; force?: boolean }) => {
    const el = scrollContainerRef.current
    if (!el) return

    if (!options?.force && (!shouldAutoScroll.current || scrolledUpRecently(userScrollUpAt))) {
      return
    }

    shouldAutoScroll.current = true
    lastProgrammaticScrollAt.current = performance.now()
    if (options?.force) {
      isForceScrolling.current = true
      setIsScrolledFarFromBottom(false)
    }

    if (options?.behavior) {
      el.scrollTo({ top: el.scrollHeight, behavior: options.behavior })
      return
    }

    el.scrollTop = el.scrollHeight
  }, [])

  const captureGeometry = useCallback(() => {
    const el = scrollContainerRef.current
    if (!el) return
    prevGeometry.current = {
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      distanceFromBottom: el.scrollHeight - el.scrollTop - el.clientHeight,
    }
  }, [])

  useLayoutEffect(() => {
    const el = scrollContainerRef.current
    if (!el || isLoading) return

    const oldCount = prevItemCount.current
    prevItemCount.current = itemCount
    const oldFirstItemKey = prevFirstItemKey.current
    prevFirstItemKey.current = firstItemKey

    if (oldCount === 0 && itemCount > 0) {
      scrollToBottom()
      return
    }

    const prev = prevGeometry.current
    const prepended = itemCount > oldCount && firstItemKey !== oldFirstItemKey
    if (prepended && !shouldAutoScroll.current) {
      if (prev) {
        const anchored = supportsScrollAnchoring() && el.scrollTop !== prev.scrollTop
        if (!anchored) el.scrollTop += el.scrollHeight - prev.scrollHeight
      }
    } else if (shouldAutoScroll.current) {
      scrollToBottom()
    } else if (
      itemCount > oldCount &&
      prev &&
      prev.distanceFromBottom < bottomThreshold &&
      el.scrollTop === prev.scrollTop
    ) {
      shouldAutoScroll.current = true
      scrollToBottom()
    }
  }, [isLoading, itemCount, firstItemKey, scrollToBottom, bottomThreshold, resetKey])

  useLayoutEffect(() => {
    if (prevIsFetchingOlder.current && !isFetchingOlder) olderFetchScheduled.current = false
    if (prevIsFetchingNewer.current && !isFetchingNewer) newerFetchScheduled.current = false
    prevIsFetchingOlder.current = isFetchingOlder
    prevIsFetchingNewer.current = isFetchingNewer
    captureGeometry()
  })

  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return

    let prevHeight = el.clientHeight

    const observer = new ResizeObserver(() => {
      const newHeight = el.clientHeight
      const delta = prevHeight - newHeight
      prevHeight = newHeight

      if (shouldAutoScroll.current && !scrolledUpRecently(userScrollUpAt)) {
        el.scrollTop = el.scrollHeight
        pinnedScrollTop.current = el.scrollTop
      } else if (delta !== 0) {
        el.scrollTop += delta
      }
      captureGeometry()
    })

    observer.observe(el)
    if (content) observer.observe(content)
    return () => observer.disconnect()
  }, [content, captureGeometry])

  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const markUp = () => {
      userScrollUpAt.current = performance.now()
    }
    let lastTouchY: number | null = null
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) markUp()
    }
    const onTouchStart = (e: TouchEvent) => {
      lastTouchY = e.touches[0]?.clientY ?? null
    }
    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY
      if (y === undefined) return
      if (lastTouchY === null) {
        lastTouchY = y
        return
      }
      if (Math.abs(y - lastTouchY) <= TOUCH_DIRECTION_HYSTERESIS_PX) return
      if (y > lastTouchY) markUp()
      lastTouchY = y
    }
    el.addEventListener("wheel", onWheel, { passive: true })
    el.addEventListener("touchstart", onTouchStart, { passive: true })
    el.addEventListener("touchmove", onTouchMove, { passive: true })
    return () => {
      el.removeEventListener("wheel", onWheel)
      el.removeEventListener("touchstart", onTouchStart)
      el.removeEventListener("touchmove", onTouchMove)
    }
  }, [content])

  const handleScroll = useCallback(() => {
    if (!scrollContainerRef.current) return

    const el = scrollContainerRef.current
    captureGeometry()
    const { scrollTop, scrollHeight, clientHeight } = el
    const isNearBottom = scrollHeight - scrollTop - clientHeight < bottomThreshold
    const distanceFromBottom = scrollHeight - scrollTop - clientHeight

    if (itemCount === 0) return

    const avgItemHeight = scrollHeight / itemCount
    const triggerPixels = triggerItemCount * avgItemHeight
    const jumpThresholdPixels = JUMP_TO_LATEST_ITEM_THRESHOLD * avgItemHeight

    const isInGracePeriod = performance.now() - lastProgrammaticScrollAt.current < 150
    const grewUnderPin = pinnedScrollTop.current !== null && scrollTop >= pinnedScrollTop.current
    if (!scrolledUpRecently(userScrollUpAt) && (isInGracePeriod || (shouldAutoScroll.current && grewUnderPin))) {
      if (isNearBottom) shouldAutoScroll.current = true
    } else {
      shouldAutoScroll.current = isNearBottom
    }

    if (isNearBottom) {
      isForceScrolling.current = false
    }

    if (!isForceScrolling.current) {
      setIsScrolledFarFromBottom(distanceFromBottom > jumpThresholdPixels)
    }

    if (onScrollNearTop && scrollTop < triggerPixels && !isFetchingOlder && !olderFetchScheduled.current) {
      const started = onScrollNearTop()
      if (started !== false) {
        olderFetchScheduled.current = true
      }
    }

    if (onScrollNearBottom && !isFetchingNewer && !newerFetchScheduled.current) {
      if (distanceFromBottom < triggerPixels) {
        const started = onScrollNearBottom()
        if (started !== false) {
          newerFetchScheduled.current = true
        }
      }
    }
  }, [
    onScrollNearTop,
    onScrollNearBottom,
    isFetchingOlder,
    isFetchingNewer,
    bottomThreshold,
    itemCount,
    triggerItemCount,
    captureGeometry,
  ])

  const disableAutoScroll = useCallback(() => {
    shouldAutoScroll.current = false
  }, [])

  return {
    scrollContainerRef,
    handleScroll,
    isScrolledFarFromBottom,
    scrollToBottom,
    disableAutoScroll,
  }
}
