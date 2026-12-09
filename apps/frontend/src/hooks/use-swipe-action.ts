import { useRef, useCallback, useState, useEffect, useLayoutEffect } from "react"
import { startedOnTouchClaimingElement } from "@/lib/touch-claim"

interface UseSwipeActionOptions {
  threshold?: number
  onSwipe: () => void
  onSwipeDown?: () => void
  downThreshold?: number
  direction?: "left" | "right"
  enabled?: boolean
}

interface SwipeHandlers {
  onTouchStart: (e: React.TouchEvent) => void
  onTouchEnd: () => void
  onTouchMove: (e: React.TouchEvent) => void
  onTouchCancel: () => void
}

export type SwipeArm = "primary" | "down"

interface UseSwipeActionReturn {
  handlers: SwipeHandlers
  isSwiping: boolean
  isPulled: boolean
  isLocked: boolean
  arm: SwipeArm
}

function findVerticalScroller(el: Element | null): HTMLElement | null {
  let node = el
  while (node && node !== document.documentElement) {
    if (node instanceof HTMLElement && node.scrollHeight > node.clientHeight) {
      const { overflowY } = getComputedStyle(node)
      if (overflowY === "auto" || overflowY === "scroll") return node
    }
    node = node.parentElement
  }
  return null
}

function findAbsoluteCell(row: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = row
  while (node && node !== document.documentElement) {
    const { position, overflowY } = getComputedStyle(node)
    if (overflowY === "auto" || overflowY === "scroll") return null
    if (position === "absolute") return node
    node = node.parentElement
  }
  return null
}

function startedInHorizontalScroller(target: EventTarget | null): boolean {
  let node = target instanceof Element ? target : null
  while (node) {
    const overflowX = window.getComputedStyle(node).overflowX
    if ((overflowX === "auto" || overflowX === "scroll") && node.scrollWidth > node.clientWidth) {
      return true
    }
    node = node.parentElement
  }
  return false
}

function swipeFollowers(host: HTMLElement): HTMLElement[] {
  const inside = Array.from(host.querySelectorAll<HTMLElement>("[data-swipe-follow]"))
  return host.matches("[data-swipe-follow]") ? [host, ...inside] : inside
}

export function useSwipeAction({
  threshold = 80,
  onSwipe,
  onSwipeDown,
  downThreshold = 24,
  direction = "left",
  enabled = true,
}: UseSwipeActionOptions): UseSwipeActionReturn {
  const startPos = useRef<{ x: number; y: number } | null>(null)
  const isHorizontalRef = useRef<boolean | null>(null)
  const lockedRef = useRef(false)
  const lockYRef = useRef(0)
  const armRef = useRef<SwipeArm>("primary")
  const elementRef = useRef<HTMLElement | null>(null)
  const frozenRef = useRef<{ scroller: HTMLElement; overflowY: string } | null>(null)
  const raisedRef = useRef<{ cell: HTMLElement; zIndex: string } | null>(null)
  const claimedRef = useRef(false)
  const hostRef = useRef<HTMLElement | null>(null)
  const positionRef = useRef<{ x: number; y: number } | null>(null)
  const [isSwiping, setIsSwiping] = useState(false)
  const [isPulled, setIsPulled] = useState(false)
  const [isLocked, setIsLocked] = useState(false)
  const [arm, setArm] = useState<SwipeArm>("primary")

  const sign = direction === "right" ? 1 : -1
  const onSwipeRef = useRef(onSwipe)
  onSwipeRef.current = onSwipe
  const claimTouchMoveRef = useRef((e: TouchEvent) => {
    if (claimedRef.current && e.cancelable) e.preventDefault()
  })
  const claimTouchMove = claimTouchMoveRef.current
  const onSwipeDownRef = useRef(onSwipeDown)
  onSwipeDownRef.current = onSwipeDown

  const releaseGesture = useCallback(() => {
    if (elementRef.current) {
      elementRef.current.removeEventListener("touchmove", claimTouchMove)
      elementRef.current = null
    }
    if (frozenRef.current) {
      frozenRef.current.scroller.style.overflowY = frozenRef.current.overflowY
      frozenRef.current = null
    }
    if (raisedRef.current) {
      raisedRef.current.cell.style.zIndex = raisedRef.current.zIndex
      raisedRef.current = null
    }
    if (hostRef.current) {
      for (const follower of swipeFollowers(hostRef.current)) {
        follower.style.removeProperty("--swipe-x")
        follower.style.removeProperty("--swipe-y")
      }
      hostRef.current = null
    }
    positionRef.current = null
    claimedRef.current = false
  }, [])

  const paint = useCallback(() => {
    if (!hostRef.current || !positionRef.current) return
    const { x, y } = positionRef.current
    for (const follower of swipeFollowers(hostRef.current)) {
      follower.style.setProperty("--swipe-x", `${x}px`)
      follower.style.setProperty("--swipe-y", `${y}px`)
    }
  }, [])

  const flagsRef = useRef({ swiping: false, pulled: false })

  useLayoutEffect(paint, [paint, isSwiping, isPulled])

  const reset = useCallback(() => {
    releaseGesture()
    startPos.current = null
    isHorizontalRef.current = null
    lockedRef.current = false
    armRef.current = "primary"
    flagsRef.current = { swiping: false, pulled: false }
    setIsSwiping(false)
    setIsPulled(false)
    setIsLocked(false)
    setArm("primary")
  }, [releaseGesture])

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (!enabled) return
      if (startedInHorizontalScroller(e.target) || startedOnTouchClaimingElement(e.target)) return
      const touch = e.touches[0]
      reset()
      startPos.current = { x: touch.clientX, y: touch.clientY }
      if (e.currentTarget instanceof HTMLElement) {
        elementRef.current = e.currentTarget
        hostRef.current = e.currentTarget.closest<HTMLElement>("[data-swipe-host]") ?? e.currentTarget
        e.currentTarget.addEventListener("touchmove", claimTouchMove, { passive: false })
      }
    },
    [enabled, reset]
  )

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (!startPos.current || !enabled) return
      const touch = e.touches[0]
      if (!touch) return

      const dx = touch.clientX - startPos.current.x
      const dy = touch.clientY - startPos.current.y

      if (isHorizontalRef.current === null) {
        if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
          isHorizontalRef.current = Math.abs(dx) > Math.abs(dy) && dx * sign > 0
          if (!isHorizontalRef.current) {
            reset()
            return
          }
        } else {
          return
        }
      }

      if (!isHorizontalRef.current) return

      const clampedOffset = sign * Math.min(Math.max(dx * sign, 0), threshold * 1.2)
      let pull = 0

      if (!claimedRef.current && Math.abs(clampedOffset) >= threshold / 2) {
        claimedRef.current = true
        const scroller = findVerticalScroller(e.target instanceof Element ? e.target : null)
        if (scroller) {
          frozenRef.current = { scroller, overflowY: scroller.style.overflowY }
          scroller.style.overflowY = "hidden"
        }
      }

      if (Math.abs(clampedOffset) >= threshold && !lockedRef.current) {
        lockedRef.current = true
        lockYRef.current = touch.clientY
        setIsLocked(true)
        try {
          navigator.vibrate?.(10)
        } catch {}
      } else if (Math.abs(clampedOffset) < threshold && lockedRef.current) {
        lockedRef.current = false
        armRef.current = "primary"
        setIsLocked(false)
        setArm("primary")
      }

      if (lockedRef.current && onSwipeDownRef.current) {
        const leg = touch.clientY - lockYRef.current
        pull = Math.min(Math.max(leg, 0), downThreshold * 1.5)
        if (leg > 0 && !raisedRef.current && elementRef.current) {
          const cell = findAbsoluteCell(elementRef.current)
          if (cell) {
            raisedRef.current = { cell, zIndex: cell.style.zIndex }
            cell.style.zIndex = "1"
          }
        }
        const nextArm: SwipeArm = leg >= downThreshold ? "down" : "primary"
        if (nextArm !== armRef.current) {
          armRef.current = nextArm
          setArm(nextArm)
          if (nextArm === "down") {
            try {
              navigator.vibrate?.(10)
            } catch {}
          }
        }
      }

      positionRef.current = { x: clampedOffset, y: pull }
      paint()
      const flags = { swiping: clampedOffset !== 0, pulled: pull > 0 }
      if (flags.swiping !== flagsRef.current.swiping) setIsSwiping(flags.swiping)
      if (flags.pulled !== flagsRef.current.pulled) setIsPulled(flags.pulled)
      flagsRef.current = flags
    },
    [enabled, threshold, downThreshold, sign, reset, paint]
  )

  const onTouchEnd = useCallback(() => {
    if (lockedRef.current) {
      if (armRef.current === "down" && onSwipeDownRef.current) onSwipeDownRef.current()
      else onSwipeRef.current()
    }
    reset()
  }, [reset])

  const onTouchCancel = useCallback(() => {
    reset()
  }, [reset])

  useEffect(() => reset, [reset])

  return {
    handlers: { onTouchStart, onTouchEnd, onTouchMove, onTouchCancel },
    isSwiping,
    isPulled,
    isLocked,
    arm,
  }
}
