import { useLayoutEffect, useRef, type RefObject } from "react"
import { ArrowUp } from "@/components/icons"

interface BoardNewPostsRowProps {
  count: number
  onReveal: () => void
  scrollerRef: RefObject<HTMLElement | null>
}

export function BoardNewPostsRow({ count, onReveal, scrollerRef }: BoardNewPostsRowProps) {
  const rowRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const height = rowRef.current?.offsetHeight ?? 0
    const shift = (delta: number) => {
      const scroller = scrollerRef.current
      if (scroller && scroller.scrollTop > 0) scroller.scrollTop += delta
    }
    shift(height)
    return () => shift(-height)
  }, [scrollerRef])

  const label = `${count} ${count === 1 ? "update" : "updates"}`
  return (
    <div ref={rowRef} className="mx-auto w-full max-w-[800px] shrink-0 px-2 sm:px-4">
      <button
        type="button"
        onClick={onReveal}
        aria-label={`Show ${label}`}
        className="group flex w-full select-none items-center gap-3 rounded-inline py-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span aria-hidden className="flex-1 border-t border-border" />
        <span className="inline-flex items-center gap-1 text-xs font-medium text-foreground group-hover:text-primary">
          <ArrowUp className="h-3.5 w-3.5" aria-hidden />
          {label}
        </span>
        <span aria-hidden className="flex-1 border-t border-border" />
      </button>
    </div>
  )
}
