import { Clock, ArrowDownAZ } from "@/components/icons"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { StreamSortMode } from "@/lib/stream-sort"
import { cn } from "@/lib/utils"

interface StreamSortToggleProps {
  value: StreamSortMode
  onChange: (mode: StreamSortMode) => void
  iconClassName?: string
  className?: string
}

export function StreamSortToggle({ value, onChange, iconClassName = "h-4 w-4", className }: StreamSortToggleProps) {
  return (
    <ToggleGroup
      type="single"
      size="sm"
      value={value}
      onValueChange={(next) => {
        if (next === "recency" || next === "alphabetical") onChange(next)
      }}
      aria-label="Sort streams"
      className={cn("shrink-0", className)}
    >
      <ToggleGroupItem value="recency" aria-label="Sort by recent activity" title="Recent activity">
        <Clock className={iconClassName} aria-hidden="true" />
      </ToggleGroupItem>
      <ToggleGroupItem value="alphabetical" aria-label="Sort A–Z" title="A–Z">
        <ArrowDownAZ className={iconClassName} aria-hidden="true" />
      </ToggleGroupItem>
    </ToggleGroup>
  )
}
