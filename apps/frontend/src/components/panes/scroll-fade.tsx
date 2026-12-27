import { useEffect, useRef, useState } from "react"
import { SCROLL_FADE_PX } from "@/components/ui/scroll-area"
import { usePaneCovered } from "./pane-host"

function scrolledUnder(el: HTMLElement): number {
  const rect = el.getBoundingClientRect()
  if (rect.width === 0) return 0
  let node = document.elementFromPoint(rect.left + rect.width / 2, rect.top + 1)
  const pane = el.closest("[data-panel-tab]")
  if (pane && node && !pane.contains(node)) return 0
  while (node && node !== document.body) {
    if (node.scrollTop > 0) return node.scrollTop
    node = node.parentElement
  }
  return 0
}

export function ScrollFade() {
  const ref = useRef<HTMLDivElement>(null)
  const [opacity, setOpacity] = useState(0)
  const covered = usePaneCovered()

  useEffect(() => {
    const el = ref.current
    if (!el || covered) {
      setOpacity(0)
      return
    }
    let frame = 0
    const check = () => {
      frame = 0
      setOpacity(Math.min(1, scrolledUnder(el) / SCROLL_FADE_PX))
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(check)
    }
    schedule()
    document.addEventListener("scroll", schedule, { capture: true, passive: true })
    window.addEventListener("resize", schedule, { passive: true })
    return () => {
      document.removeEventListener("scroll", schedule, { capture: true })
      window.removeEventListener("resize", schedule)
      cancelAnimationFrame(frame)
    }
  }, [covered])

  return (
    <div
      ref={ref}
      aria-hidden
      data-scroll-fade=""
      className="pointer-events-none absolute inset-x-0 top-full z-10 bg-[linear-gradient(hsl(var(--fade-surface,var(--background))),hsl(var(--fade-surface,var(--background))/0))]"
      style={{ height: SCROLL_FADE_PX, opacity }}
    />
  )
}
