import * as React from "react"
import * as ScrollAreaPrimitive from "@radix-ui/react-scroll-area"

import { cn } from "@/lib/utils"

export const SCROLL_FADE_PX = 24

type FadeAxis = "x" | "y"

export const EDGE_FADE_CLASS =
  "scroll-py-6 [--fade-end:0px] [--fade-start:0px] [mask-image:linear-gradient(to_bottom,transparent,black_var(--fade-start),black_calc(100%-var(--fade-end)),transparent)]"

const EDGE_FADE_X_CLASS =
  "scroll-px-6 [--fade-end:0px] [--fade-start:0px] [mask-image:linear-gradient(to_right,transparent,black_var(--fade-start),black_calc(100%-var(--fade-end)),transparent)]"

export function useEdgeFade<T extends HTMLElement>(enabled: boolean, axis: FadeAxis = "y") {
  const [el, setEl] = React.useState<T | null>(null)

  React.useEffect(() => {
    if (!enabled || !el) return
    let frame = 0
    const update = () => {
      frame = 0
      const before = axis === "x" ? el.scrollLeft : el.scrollTop
      const hidden = axis === "x" ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight
      el.style.setProperty("--fade-start", `${Math.min(SCROLL_FADE_PX, Math.max(0, before))}px`)
      el.style.setProperty("--fade-end", `${Math.min(SCROLL_FADE_PX, Math.max(0, hidden - before))}px`)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    update()
    el.addEventListener("scroll", schedule, { passive: true })
    const resize = new ResizeObserver(schedule)
    const observeAll = () => {
      resize.observe(el)
      for (const child of el.children) resize.observe(child)
    }
    const mutation = new MutationObserver(() => {
      observeAll()
      schedule()
    })
    observeAll()
    mutation.observe(el, { childList: true })
    return () => {
      el.removeEventListener("scroll", schedule)
      resize.disconnect()
      mutation.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [enabled, el, axis])

  return setEl
}

const FadeScroll = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & { axis?: FadeAxis }>(
  ({ className, axis = "y", ...props }, ref) => {
    const fadeRef = useEdgeFade<HTMLDivElement>(true, axis)
    const setRef = React.useCallback(
      (el: HTMLDivElement | null) => {
        fadeRef(el)
        if (typeof ref === "function") ref(el)
        else if (ref) ref.current = el
      },
      [fadeRef, ref]
    )
    const axisClass = axis === "x" ? ["overflow-x-auto", EDGE_FADE_X_CLASS] : ["overflow-y-auto", EDGE_FADE_CLASS]
    return <div ref={setRef} className={cn(axisClass, className)} {...props} />
  }
)
FadeScroll.displayName = "FadeScroll"

const ScrollArea = React.forwardRef<
  React.ElementRef<typeof ScrollAreaPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof ScrollAreaPrimitive.Root> & { edgeFade?: boolean }
>(({ className, children, edgeFade = false, ...props }, ref) => {
  const viewportRef = useEdgeFade<HTMLDivElement>(edgeFade)
  return (
    <ScrollAreaPrimitive.Root ref={ref} className={cn("relative overflow-hidden", className)} {...props}>
      <ScrollAreaPrimitive.Viewport
        ref={viewportRef}
        className={cn("h-full w-full rounded-[inherit]", edgeFade && EDGE_FADE_CLASS)}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  )
})
ScrollArea.displayName = ScrollAreaPrimitive.Root.displayName

const ScrollBar = React.forwardRef<
  React.ElementRef<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>,
  React.ComponentPropsWithoutRef<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>
>(({ className, orientation = "vertical", ...props }, ref) => (
  <ScrollAreaPrimitive.ScrollAreaScrollbar
    ref={ref}
    orientation={orientation}
    className={cn(
      "flex touch-none select-none transition-colors",
      orientation === "vertical" && "h-full w-2.5 border-l border-l-transparent p-[1px]",
      orientation === "horizontal" && "h-2.5 flex-col border-t border-t-transparent p-[1px]",
      className
    )}
    {...props}
  >
    <ScrollAreaPrimitive.ScrollAreaThumb className="relative flex-1 rounded-full bg-border" />
  </ScrollAreaPrimitive.ScrollAreaScrollbar>
))
ScrollBar.displayName = ScrollAreaPrimitive.ScrollAreaScrollbar.displayName

export { FadeScroll, ScrollArea, ScrollBar }
