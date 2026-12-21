import { useState, useEffect, useRef, useCallback, type ReactNode, type KeyboardEvent } from "react"
import { Input } from "@/components/ui/input"
import { Search } from "@/components/icons"
import { cn } from "@/lib/utils"

export interface SearchableListItem {
  id: string
  label: string
  description?: string
}

interface SearchableListProps<T extends SearchableListItem> {
  items: T[]
  renderItem: (item: T, highlighted: boolean) => ReactNode
  onSelect: (item: T) => void
  placeholder?: string
  search: string
  onSearchChange: (value: string) => void
  emptyMessage?: string
  maxHeight?: number
  className?: string
  icon?: React.ComponentType<{ className?: string }>
}

export function SearchableList<T extends SearchableListItem>({
  items,
  renderItem,
  onSelect,
  placeholder = "Search...",
  search,
  onSearchChange,
  emptyMessage = "No results found",
  maxHeight = 192,
  className,
  icon: Icon = Search,
}: SearchableListProps<T>) {
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setHighlightedIndex(items.length > 0 ? 0 : -1)
  }, [items.length, search])

  useEffect(() => {
    if (listRef.current && highlightedIndex >= 0) {
      const el = listRef.current.querySelector(`[data-index="${highlightedIndex}"]`)
      el?.scrollIntoView({ block: "nearest" })
    }
  }, [highlightedIndex])

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (items.length === 0) return

      switch (e.key) {
        case "ArrowDown":
          e.preventDefault()
          setHighlightedIndex((prev) => (prev < items.length - 1 ? prev + 1 : prev))
          break
        case "ArrowUp":
          e.preventDefault()
          setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : prev))
          break
        case "Enter":
          e.preventDefault()
          if (highlightedIndex >= 0 && highlightedIndex < items.length) {
            onSelect(items[highlightedIndex])
          }
          break
      }
    },
    [items, highlightedIndex, onSelect]
  )

  return (
    <div className={cn("space-y-2", className)}>
      <div className="relative">
        <Icon className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
        <Input
          ref={inputRef}
          type="text"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className="h-8 pl-8 pr-3"
        />
      </div>

      {search.length > 0 && (
        <div
          ref={listRef}
          role="listbox"
          className="overflow-y-auto rounded-control border border-border bg-background"
          style={{ maxHeight }}
        >
          {items.length === 0 ? (
            <div className="px-3 py-3 text-sm text-muted-foreground text-center">{emptyMessage}</div>
          ) : (
            items.map((item, index) => (
              <div
                key={item.id}
                role="option"
                aria-selected={index === highlightedIndex}
                data-index={index}
                className={cn(
                  "cursor-default select-none transition-colors",
                  index === highlightedIndex ? "bg-accent" : "hover:bg-row-hover"
                )}
                onMouseEnter={() => setHighlightedIndex(index)}
                onClick={() => onSelect(item)}
              >
                {renderItem(item, index === highlightedIndex)}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}
