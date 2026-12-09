import { ArrowUp } from "lucide-react"
import { cn } from "@/lib/utils"
import { useForwardScroll } from "@/hooks/use-forward-scroll"

interface BoardNewPostsPillProps {
  count: number
  onReveal: () => void
  scrollerRef: React.RefObject<HTMLElement | null>
}

export function BoardNewPostsPill({ count, onReveal, scrollerRef }: BoardNewPostsPillProps) {
  const forwardScroll = useForwardScroll(scrollerRef)
  return (
    <div className="pointer-events-none absolute left-1/2 top-2 z-20 -translate-x-1/2">
      <button
        type="button"
        onClick={onReveal}
        aria-label={`Show ${count} ${count === 1 ? "update" : "updates"}`}
        {...forwardScroll}
        className={cn(
          "pointer-events-auto inline-flex items-center gap-1 rounded-full border px-3 py-1.5",
          "bg-background/95 text-xs font-medium text-primary shadow-sm backdrop-blur",
          "transition-colors hover:bg-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        )}
      >
        <ArrowUp className="-ml-0.5 h-3 w-3" aria-hidden />
        {count} {count === 1 ? "update" : "updates"}
      </button>
    </div>
  )
}
