import { useEffect, useRef, useState } from "react"
import { cn } from "@/lib/utils"
import { usePaneCovered } from "./pane-host"

function scrolledUnder(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect()
  if (rect.width === 0) return false
  let node = document.elementFromPoint(rect.left + rect.width / 2, rect.top + 1)
  const pane = el.closest("[data-panel-tab]")
  if (pane && node && !pane.contains(node)) return false
  while (node && node !== document.body) {
    if (node.scrollTop > 0) return true
    node = node.parentElement
  }
  return false
}

export function ScrollFade() {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const covered = usePaneCovered()

  useEffect(() => {
    const el = ref.current
    if (!el || covered) {
      setVisible(false)
      return
    }
    let frame = 0
    const check = () => {
      frame = 0
      setVisible(scrolledUnder(el))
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
      className={cn(
        "pointer-events-none absolute inset-x-0 top-full z-10 h-10 transition-opacity duration-150",
        "bg-[linear-gradient(hsl(var(--background))_0%,hsl(var(--background)/0.85)_25%,hsl(var(--background)/0)_100%)]",
        visible ? "opacity-100" : "opacity-0"
      )}
    />
  )
}
