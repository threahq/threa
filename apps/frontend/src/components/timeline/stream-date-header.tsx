import { useState } from "react"
import { ChevronDown } from "lucide-react"
import { LazyPopover } from "@/components/ui/lazy-overlay"
import { PopoverContent } from "@/components/ui/popover"
import { formatDayDivider } from "@/lib/dates"
import { DateJumpMenu } from "./date-jump-menu"
import { useForwardScroll } from "@/hooks/use-forward-scroll"
import { cn } from "@/lib/utils"

interface StreamDateHeaderProps {
  dayStartMs: number | null
  visible: boolean
  onJumpToDate: (date: Date) => void
  scrollerRef?: React.RefObject<HTMLElement | null>
}

export function StreamDateHeader({ dayStartMs, visible, onJumpToDate, scrollerRef }: StreamDateHeaderProps) {
  const [open, setOpen] = useState(false)
  const forwardScroll = useForwardScroll(scrollerRef, !open)

  if (dayStartMs == null) return null
  const label = formatDayDivider(new Date(dayStartMs))

  const jump = (date: Date) => {
    onJumpToDate(date)
    setOpen(false)
  }

  return (
    <div
      className={cn(
        "pointer-events-none absolute left-1/2 top-2 z-20 -translate-x-1/2 transition-opacity duration-200",
        visible ? "opacity-100" : "opacity-0"
      )}
    >
      <LazyPopover
        open={open}
        onOpenChange={setOpen}
        trigger={
          <button
            type="button"
            aria-label={`Jump to date — showing ${label}`}
            tabIndex={visible ? undefined : -1}
            {...forwardScroll}
            className={cn(
              visible ? "pointer-events-auto" : "pointer-events-none",
              "inline-flex items-center gap-1 rounded-full border bg-background/95 px-3 py-1.5",
              "text-xs font-medium text-muted-foreground shadow-sm backdrop-blur",
              "transition-colors hover:bg-accent hover:text-foreground",
              "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            )}
          >
            <span>{label}</span>
            <ChevronDown className="h-3 w-3 -mr-0.5 opacity-60" aria-hidden />
          </button>
        }
      >
        <PopoverContent align="center" className="w-64 p-0">
          <DateJumpMenu defaultMonth={new Date(dayStartMs)} onPick={jump} />
        </PopoverContent>
      </LazyPopover>
    </div>
  )
}
