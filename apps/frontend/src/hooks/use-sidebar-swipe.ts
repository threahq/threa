import { useRef, useState, useEffect } from "react"
import { startedOnTouchClaimingElement } from "@/lib/touch-claim"

const OS_GESTURE_ZONE = 8

const LOCK_THRESHOLD = 10

const VELOCITY_THRESHOLD = 0.3

const POSITION_THRESHOLD = 0.5

const SNAP_MS = 200

interface SwipeTracker {
  startX: number
  startY: number
  currentX: number
  locked: boolean
  horizontal: boolean
  opening: boolean
  lastX: number
  lastTime: number
  velocity: number
}

interface UseSidebarSwipeOptions {
  isOpen: boolean
  isMobile: boolean
  onOpen: () => void
  onClose: () => void
  onCloseStart: () => void
}

export function useSidebarSwipe({ isOpen, isMobile, onOpen, onClose, onCloseStart }: UseSidebarSwipeOptions) {
  const [isSwiping, setIsSwiping] = useState(false)
  const sidebarRef = useRef<HTMLElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const trackerRef = useRef<SwipeTracker | null>(null)
  const snapTimeoutRef = useRef<number | null>(null)
  const clearStylesRafRef = useRef<number | null>(null)

  const stateRef = useRef({ isOpen, onOpen, onClose, onCloseStart })
  stateRef.current = { isOpen, onOpen, onClose, onCloseStart }

  useEffect(() => {
    if (!isSwiping && isMobile) {
      clearStylesRafRef.current = requestAnimationFrame(() => {
        clearStylesRafRef.current = null
        if (sidebarRef.current) {
          sidebarRef.current.style.transform = ""
          sidebarRef.current.style.transition = ""
        }
        if (backdropRef.current) {
          backdropRef.current.style.opacity = ""
          backdropRef.current.style.pointerEvents = ""
          backdropRef.current.style.transition = ""
        }
      })
    }
    return () => {
      if (clearStylesRafRef.current !== null) {
        cancelAnimationFrame(clearStylesRafRef.current)
        clearStylesRafRef.current = null
      }
    }
  }, [isSwiping, isMobile])

  useEffect(() => {
    if (!isMobile) return

    const sidebarWidth = () => sidebarRef.current?.offsetWidth ?? 280

    let frozenScroller: HTMLElement | null = null
    let frozenOverflowY = ""

    const freezeScrolling = (target: EventTarget | null) => {
      const scroller = findVerticalScroller(target as Element | null)
      if (scroller) {
        frozenScroller = scroller
        frozenOverflowY = scroller.style.overflowY
        scroller.style.overflowY = "hidden"
      }
    }

    const unfreezeScrolling = () => {
      if (frozenScroller) {
        frozenScroller.style.overflowY = frozenOverflowY
        frozenScroller = null
        frozenOverflowY = ""
      }
    }

    const applyVisuals = (progress: number) => {
      const p = Math.max(0, Math.min(1, progress))
      if (sidebarRef.current) {
        sidebarRef.current.style.transform = `translateX(${(p - 1) * 100}%)`
      }
      if (backdropRef.current) {
        backdropRef.current.style.opacity = String(p)
        backdropRef.current.style.pointerEvents = p > 0.01 ? "auto" : "none"
      }
    }

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        trackerRef.current = null
        return
      }

      const { isOpen } = stateRef.current
      const touch = e.touches[0]

      if (!isOpen && touch.clientX < OS_GESTURE_ZONE) return

      if (hasHorizontalScroll(touch.target as Element | null)) return

      if (startedOnTouchClaimingElement(touch.target)) return

      if (isInsideModalOverlay(touch.target as Element | null)) return

      trackerRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        currentX: touch.clientX,
        locked: false,
        horizontal: false,
        opening: !isOpen,
        lastX: touch.clientX,
        lastTime: performance.now(),
        velocity: 0,
      }
    }

    const onTouchMove = (e: TouchEvent) => {
      const t = trackerRef.current
      if (!t) return

      if (e.touches.length > 1) {
        trackerRef.current = null
        unfreezeScrolling()
        if (sidebarRef.current?.style.transform) {
          sidebarRef.current.style.transform = ""
          sidebarRef.current.style.transition = ""
        }
        if (backdropRef.current?.style.opacity) {
          backdropRef.current.style.opacity = ""
          backdropRef.current.style.pointerEvents = ""
          backdropRef.current.style.transition = ""
        }
        setIsSwiping(false)
        return
      }

      const touch = e.touches[0]
      const dx = touch.clientX - t.startX
      const dy = touch.clientY - t.startY

      if (!t.locked) {
        const adx = Math.abs(dx)
        const ady = Math.abs(dy)
        if (adx < LOCK_THRESHOLD && ady < LOCK_THRESHOLD) return

        t.locked = true

        t.horizontal = t.opening ? adx > ady * 1.5 : adx > ady

        if (t.horizontal) {
          if (t.opening && dx <= 0) t.horizontal = false
          if (!t.opening && dx >= 0) t.horizontal = false
        }

        if (!t.horizontal) {
          trackerRef.current = null
          return
        }

        if (!t.opening) stateRef.current.onCloseStart()

        if (snapTimeoutRef.current !== null) {
          window.clearTimeout(snapTimeoutRef.current)
          snapTimeoutRef.current = null
        }

        e.preventDefault()
        freezeScrolling(e.target)

        const now = performance.now()
        const dt = now - t.lastTime
        if (dt > 0) {
          t.velocity = (touch.clientX - t.lastX) / dt
        }
        t.currentX = touch.clientX
        t.lastX = touch.clientX
        t.lastTime = now

        const w = sidebarWidth()
        applyVisuals(t.opening ? Math.max(0, dx) / w : 1 + Math.min(0, dx) / w)
        setIsSwiping(true)
        return
      }

      if (!t.horizontal) return
      e.preventDefault()

      const now = performance.now()
      const dt = now - t.lastTime
      if (dt > 0) {
        t.velocity = (touch.clientX - t.lastX) / dt
        t.lastX = touch.clientX
        t.lastTime = now
      }
      t.currentX = touch.clientX

      const w = sidebarWidth()
      applyVisuals(t.opening ? Math.max(0, dx) / w : 1 + Math.min(0, dx) / w)
    }

    const onTouchEnd = () => {
      const t = trackerRef.current
      trackerRef.current = null
      unfreezeScrolling()

      if (!t || !t.locked || !t.horizontal) {
        if (snapTimeoutRef.current === null) {
          setIsSwiping(false)
        }
        return
      }

      const w = sidebarWidth()
      const dx = t.currentX - t.startX

      const shouldComplete = t.opening
        ? dx / w > POSITION_THRESHOLD || t.velocity > VELOCITY_THRESHOLD
        : Math.abs(dx) / w > POSITION_THRESHOLD || t.velocity < -VELOCITY_THRESHOLD

      if (sidebarRef.current) sidebarRef.current.style.transition = `transform ${SNAP_MS}ms ease-out`
      if (backdropRef.current) backdropRef.current.style.transition = `opacity ${SNAP_MS}ms ease-out`

      if (shouldComplete) {
        applyVisuals(t.opening ? 1 : 0)
      } else {
        applyVisuals(t.opening ? 0 : 1)
      }

      const opening = t.opening
      window.clearTimeout(snapTimeoutRef.current ?? undefined)
      snapTimeoutRef.current = window.setTimeout(() => {
        if (shouldComplete) {
          const { onOpen, onClose } = stateRef.current
          opening ? onOpen() : onClose()
        }
        snapTimeoutRef.current = null
        setIsSwiping(false)
      }, SNAP_MS + 20)
    }

    document.addEventListener("touchstart", onTouchStart, { passive: true })
    document.addEventListener("touchmove", onTouchMove, { passive: false })
    document.addEventListener("touchend", onTouchEnd)
    document.addEventListener("touchcancel", onTouchEnd)

    return () => {
      document.removeEventListener("touchstart", onTouchStart)
      document.removeEventListener("touchmove", onTouchMove)
      document.removeEventListener("touchend", onTouchEnd)
      document.removeEventListener("touchcancel", onTouchEnd)
      window.clearTimeout(snapTimeoutRef.current ?? undefined)
      snapTimeoutRef.current = null
      unfreezeScrolling()
      setIsSwiping(false)
      if (sidebarRef.current) {
        sidebarRef.current.style.transform = ""
        sidebarRef.current.style.transition = ""
      }
      if (backdropRef.current) {
        backdropRef.current.style.opacity = ""
        backdropRef.current.style.pointerEvents = ""
        backdropRef.current.style.transition = ""
      }
    }
  }, [isMobile])

  return { isSwiping, sidebarRef, backdropRef }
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

function isInsideModalOverlay(el: Element | null): boolean {
  let node = el
  while (node && node !== document.documentElement) {
    if (node instanceof HTMLElement && node.getAttribute("role") === "dialog") return true
    node = node.parentElement
  }
  return false
}

function hasHorizontalScroll(el: Element | null): boolean {
  let node = el
  while (node && node !== document.documentElement) {
    if (node.scrollWidth > node.clientWidth) {
      const { overflowX } = getComputedStyle(node)
      if (overflowX === "auto" || overflowX === "scroll") return true
    }
    node = node.parentElement
  }
  return false
}
