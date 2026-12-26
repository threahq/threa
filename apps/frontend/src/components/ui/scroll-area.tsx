import * as React from "react"
import * as ScrollAreaPrimitive from "@radix-ui/react-scroll-area"

import { cn } from "@/lib/utils"

export const SCROLL_FADE_PX = 24

export const EDGE_FADE_CLASS =
  "scroll-py-6 [--fade-bottom:0px] [--fade-top:0px] [mask-image:linear-gradient(to_bottom,transparent,black_var(--fade-top),black_calc(100%-var(--fade-bottom)),transparent)]"

export function useEdgeFade<T extends HTMLElement>(enabled: boolean) {
  const [el, setEl] = React.useState<T | null>(null)

  React.useEffect(() => {
    if (!enabled || !el) return
    let frame = 0
    const update = () => {
      frame = 0
      const below = el.scrollHeight - el.clientHeight - el.scrollTop
      el.style.setProperty("--fade-top", `${Math.min(SCROLL_FADE_PX, Math.max(0, el.scrollTop))}px`)
      el.style.setProperty("--fade-bottom", `${Math.min(SCROLL_FADE_PX, Math.max(0, below))}px`)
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
  }, [enabled, el])

  return setEl
}

const FadeScroll = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => {
    const fadeRef = useEdgeFade<HTMLDivElement>(true)
    const setRef = React.useCallback(
      (el: HTMLDivElement | null) => {
        fadeRef(el)
        if (typeof ref === "function") ref(el)
        else if (ref) ref.current = el
      },
      [fadeRef, ref]
    )
    return <div ref={setRef} className={cn("overflow-y-auto", EDGE_FADE_CLASS, className)} {...props} />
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
