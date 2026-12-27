import { useLayoutEffect, type RefObject } from "react"
import { effectiveViewportHeight, isEditableFocused } from "./use-visual-viewport"

export function useKeyboardLift(ref: RefObject<HTMLElement | null>, enabled: boolean): void {
  useLayoutEffect(() => {
    const el = ref.current
    if (!enabled || !el) return
    const vv = window.visualViewport
    let lifted = 0
    const measure = () => {
      const visibleBottom = (vv?.offsetTop ?? 0) + effectiveViewportHeight()
      const box = el.getBoundingClientRect()
      const writingInView = isEditableFocused() && el.contains(document.activeElement) && box.top < visibleBottom
      const covered = writingInView ? Math.max(0, Math.round(box.bottom - visibleBottom)) : 0
      if (covered === lifted) return
      lifted = covered
      el.style.paddingBottom = covered > 0 ? `${covered}px` : ""
    }
    const onFocusOut = (event: FocusEvent) => {
      const focusStaysInside = event.relatedTarget instanceof Node && el.contains(event.relatedTarget)
      if (!focusStaysInside) measure()
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el, { box: "border-box" })
    vv?.addEventListener("resize", measure)
    vv?.addEventListener("scroll", measure)
    window.addEventListener("resize", measure)
    document.addEventListener("focusin", measure)
    document.addEventListener("focusout", onFocusOut)
    return () => {
      observer.disconnect()
      vv?.removeEventListener("resize", measure)
      vv?.removeEventListener("scroll", measure)
      window.removeEventListener("resize", measure)
      document.removeEventListener("focusin", measure)
      document.removeEventListener("focusout", onFocusOut)
      el.style.paddingBottom = ""
    }
  }, [ref, enabled])
}
