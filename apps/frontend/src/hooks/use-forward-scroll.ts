import { useRef, type RefObject, type TouchEvent, type WheelEvent } from "react"

export function useForwardScroll(scrollerRef: RefObject<HTMLElement | null> | undefined, enabled = true) {
  const touchStartY = useRef<number | null>(null)
  const finishTouch = (type: "touchend" | "touchcancel", e: TouchEvent) => {
    touchStartY.current = null
    if (enabled) {
      scrollerRef?.current?.dispatchEvent(new window.TouchEvent(type, { touches: Array.from(e.nativeEvent.touches) }))
    }
  }

  return {
    onWheel: (e: WheelEvent) => {
      const scroller = scrollerRef?.current
      if (!enabled || !scroller) return
      scroller.dispatchEvent(
        new window.WheelEvent("wheel", { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode })
      )
      scroller.scrollBy({ top: e.deltaY })
    },
    onTouchStart: (e: TouchEvent) => {
      touchStartY.current = enabled ? (e.touches[0]?.clientY ?? null) : null
      if (enabled) {
        scrollerRef?.current?.dispatchEvent(
          new window.TouchEvent("touchstart", { touches: Array.from(e.nativeEvent.touches) })
        )
      }
    },
    onTouchMove: (e: TouchEvent) => {
      if (touchStartY.current == null) return
      const y = e.touches[0]?.clientY ?? touchStartY.current
      const scroller = scrollerRef?.current
      scroller?.dispatchEvent(new window.TouchEvent("touchmove", { touches: Array.from(e.nativeEvent.touches) }))
      scroller?.scrollBy({ top: touchStartY.current - y })
      touchStartY.current = y
    },
    onTouchEnd: (e: TouchEvent) => finishTouch("touchend", e),
    onTouchCancel: (e: TouchEvent) => finishTouch("touchcancel", e),
  }
}
