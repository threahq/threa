import { useState, useEffect, useRef } from "react"

export const KEYBOARD_VIEWPORT_THRESHOLD_PX = 100

const POLL_DURATION = 600

const GROWTH_DEBOUNCE_MS = 150

const OPTIMISTIC_CLOSE_SUPPRESS_MS = 500

export const VIEWPORT_RECONCILE_TOLERANCE_PX = 8

const VIEWPORT_HEIGHT_VAR = "--viewport-height"

export function useVisualViewport(enabled: boolean): boolean {
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false)
  const pollRafId = useRef(0)
  const scrollRafId = useRef(0)
  const settleTimeoutId = useRef(0)
  const baseHeight = useRef(typeof window !== "undefined" ? window.innerHeight : 0)

  useEffect(() => {
    if (!enabled) return

    const vv = window.visualViewport
    const docEl = document.documentElement

    if (isIOS()) {
      const measureOpen = () => {
        const vvHeight = vv ? vv.height : window.innerHeight
        const open = isEditableFocused() && vvHeight < window.innerHeight - KEYBOARD_VIEWPORT_THRESHOLD_PX
        setIsKeyboardOpen((prev) => (prev !== open ? open : prev))
      }
      measureOpen()
      if (vv) {
        vv.addEventListener("resize", measureOpen)
        vv.addEventListener("scroll", measureOpen)
      }
      window.addEventListener("resize", measureOpen)
      document.addEventListener("focusin", measureOpen)
      document.addEventListener("focusout", measureOpen)
      return () => {
        if (vv) {
          vv.removeEventListener("resize", measureOpen)
          vv.removeEventListener("scroll", measureOpen)
        }
        window.removeEventListener("resize", measureOpen)
        document.removeEventListener("focusin", measureOpen)
        document.removeEventListener("focusout", measureOpen)
      }
    }

    baseHeight.current = window.innerHeight
    let lastWrittenHeight = Number.NaN
    let pendingGrowthHeight = Number.NaN
    let growthTimerId = 0
    let suppressWritesUntil = 0
    let optimisticCloseTimeoutId = 0
    let reconcileTimeoutId = 0

    const measureEffectiveHeight = () => {
      const vvHeight = vv ? vv.height : window.innerHeight

      const editableFocused = isEditableFocused()
      const looksLikePhantomShrink =
        !!vv && !editableFocused && vvHeight < window.innerHeight - KEYBOARD_VIEWPORT_THRESHOLD_PX
      return looksLikePhantomShrink ? window.innerHeight : vvHeight
    }

    const applyHeight = (px: number) => {
      docEl.style.setProperty(VIEWPORT_HEIGHT_VAR, `${px}px`)
      lastWrittenHeight = px
    }

    const cancelPendingGrowth = () => {
      clearTimeout(growthTimerId)
      pendingGrowthHeight = Number.NaN
    }

    const update = () => {
      const effectiveHeight = measureEffectiveHeight()
      const frozen = performance.now() < suppressWritesUntil

      let keyboardOpen = vv ? effectiveHeight < window.innerHeight - KEYBOARD_VIEWPORT_THRESHOLD_PX : false

      if (!keyboardOpen) {
        keyboardOpen = effectiveHeight < baseHeight.current - KEYBOARD_VIEWPORT_THRESHOLD_PX
      }

      if (frozen) {
        keyboardOpen = false
      } else if (!keyboardOpen) {
        baseHeight.current = window.innerHeight
      }

      if (frozen) {
      } else if (effectiveHeight !== lastWrittenHeight) {
        if (Number.isNaN(lastWrittenHeight) || effectiveHeight < lastWrittenHeight) {
          cancelPendingGrowth()
          applyHeight(effectiveHeight)
        } else if (effectiveHeight !== pendingGrowthHeight) {
          cancelPendingGrowth()
          pendingGrowthHeight = effectiveHeight
          growthTimerId = window.setTimeout(() => {
            pendingGrowthHeight = Number.NaN
            const settled = measureEffectiveHeight()
            if (settled !== lastWrittenHeight) applyHeight(settled)
          }, GROWTH_DEBOUNCE_MS)
        }
      } else {
        cancelPendingGrowth()
      }

      setIsKeyboardOpen((prev) => (prev !== keyboardOpen ? keyboardOpen : prev))

      if (vv && vv.offsetTop > 0) {
        window.scrollTo(0, 0)
      }
    }

    const pollForDuration = (ms: number) => {
      cancelAnimationFrame(pollRafId.current)
      clearTimeout(settleTimeoutId.current)
      const start = performance.now()
      const poll = () => {
        update()
        if (performance.now() - start < ms) {
          pollRafId.current = requestAnimationFrame(poll)
        }
      }
      pollRafId.current = requestAnimationFrame(poll)
      settleTimeoutId.current = window.setTimeout(update, ms + 200)
    }

    const onScroll = () => {
      cancelAnimationFrame(scrollRafId.current)
      scrollRafId.current = requestAnimationFrame(update)
    }

    const onEditableFocusChange = (e: FocusEvent) => {
      if (!(e.target instanceof HTMLElement && isEditable(e.target))) return
      if (e.type === "focusin") {
        suppressWritesUntil = 0
        clearTimeout(reconcileTimeoutId)
      } else {
        clearTimeout(optimisticCloseTimeoutId)
        optimisticCloseTimeoutId = window.setTimeout(() => {
          if (isEditableFocused()) return
          if (baseHeight.current > lastWrittenHeight) {
            cancelPendingGrowth()
            suppressWritesUntil = performance.now() + OPTIMISTIC_CLOSE_SUPPRESS_MS
            applyHeight(baseHeight.current)
            setIsKeyboardOpen(false)
            clearTimeout(reconcileTimeoutId)
            reconcileTimeoutId = window.setTimeout(() => {
              const settled = measureEffectiveHeight()
              if (Math.abs(settled - lastWrittenHeight) > VIEWPORT_RECONCILE_TOLERANCE_PX) applyHeight(settled)
            }, OPTIMISTIC_CLOSE_SUPPRESS_MS)
          }
        }, 0)
      }
      pollForDuration(POLL_DURATION)
    }

    const onViewportResize = () => {
      update()
      pollForDuration(POLL_DURATION)
    }

    const onPageShow = () => {
      baseHeight.current = window.innerHeight
      pollForDuration(POLL_DURATION)
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") pollForDuration(POLL_DURATION)
    }

    update()

    if (vv) {
      vv.addEventListener("resize", onViewportResize)
      vv.addEventListener("scroll", onScroll)
    }
    window.addEventListener("resize", onViewportResize)
    document.addEventListener("focusin", onEditableFocusChange)
    document.addEventListener("focusout", onEditableFocusChange)
    window.addEventListener("pageshow", onPageShow)
    document.addEventListener("visibilitychange", onVisibilityChange)

    return () => {
      cancelAnimationFrame(pollRafId.current)
      cancelAnimationFrame(scrollRafId.current)
      clearTimeout(settleTimeoutId.current)
      clearTimeout(optimisticCloseTimeoutId)
      clearTimeout(reconcileTimeoutId)
      cancelPendingGrowth()
      if (vv) {
        vv.removeEventListener("resize", onViewportResize)
        vv.removeEventListener("scroll", onScroll)
      }
      window.removeEventListener("resize", onViewportResize)
      document.removeEventListener("focusin", onEditableFocusChange)
      document.removeEventListener("focusout", onEditableFocusChange)
      window.removeEventListener("pageshow", onPageShow)
      document.removeEventListener("visibilitychange", onVisibilityChange)
      docEl.style.removeProperty(VIEWPORT_HEIGHT_VAR)
    }
  }, [enabled])

  return enabled ? isKeyboardOpen : false
}

function isEditable(el: HTMLElement): boolean {
  const tag = el.tagName
  if (tag === "INPUT" || tag === "TEXTAREA") return true
  if (el.isContentEditable) return true
  return false
}

export function isEditableFocused(): boolean {
  const el = document.activeElement
  return el instanceof HTMLElement && isEditable(el)
}

function isIOS(): boolean {
  if (typeof navigator === "undefined") return false
  if (/iPhone|iPod|iPad/.test(navigator.platform)) return true
  return /Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1
}
