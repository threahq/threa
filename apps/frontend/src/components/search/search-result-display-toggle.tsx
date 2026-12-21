import { List, Group } from "@/components/icons"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { cn } from "@/lib/utils"
import type { SearchResultDisplayMode } from "@/lib/search-result-display-mode"

interface SearchResultDisplayToggleProps {
  value: SearchResultDisplayMode
  onChange: (mode: SearchResultDisplayMode) => void
  size?: "sm" | "touch"
  className?: string
}

const ITEM_CLASS = "gap-1 px-2 text-[11px]"

const ITEM_SIZE: Record<NonNullable<SearchResultDisplayToggleProps["size"]>, string> = {
  sm: "h-6",
  touch: "h-9",
}

export function SearchResultDisplayToggle({ value, onChange, size = "sm", className }: SearchResultDisplayToggleProps) {
  return (
    <ToggleGroup
      type="single"
      variant="segmented"
      size="sm"
      value={value}
      onValueChange={(next) => {
        if (next === "clusters" || next === "ranked") onChange(next)
      }}
      aria-label="Search result display"
      className={className}
    >
      <ToggleGroupItem
        value="clusters"
        aria-label="Grouped results"
        title="Grouped results"
        className={cn(ITEM_CLASS, ITEM_SIZE[size])}
      >
        <Group aria-hidden="true" />
        <span>Grouped</span>
      </ToggleGroupItem>
      <ToggleGroupItem
        value="ranked"
        aria-label="Ranked results"
        title="Ranked results"
        className={cn(ITEM_CLASS, ITEM_SIZE[size])}
      >
        <List aria-hidden="true" />
        <span>Ranked</span>
      </ToggleGroupItem>
    </ToggleGroup>
  )
}
