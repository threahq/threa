import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, memo } from "react"
import { useFloating, offset, flip, shift, size, autoUpdate } from "@floating-ui/react"
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso"
import { cn } from "@/lib/utils"
import {
  DESKTOP_GRID_COLUMNS as GRID_COLUMNS,
  EMOJI_ROW_HEIGHT as ROW_HEIGHT,
  buildGridLayout,
  moveSelection,
  rowOf,
} from "@/lib/emoji-picker"
import { useEmojiListFit } from "@/hooks/use-emoji-list-fit"
import type { EmojiEntry } from "@threahq/types"
import { useParams } from "react-router-dom"
import { EmojiGlyph } from "@/components/workspace-emoji"
import { AddCustomEmojiLink } from "@/components/add-custom-emoji-link"
import { useAddCustomEmojiHref } from "@/hooks/use-custom-emoji"
import type { SuggestionListRef } from "./suggestion-list"

const VirtuosoPadding = () => <div className="h-2" />
const EMPTY_RECENT: EmojiEntry[] = []

export interface EmojiGridProps {
  recent: EmojiEntry[]
  all: EmojiEntry[]
  clientRect: (() => DOMRect | null) | null
  command: (item: EmojiEntry) => void
}

interface EmojiButtonProps {
  item: EmojiEntry
  isSelected: boolean
  onClick: () => void
  onMouseEnter: () => void
}

const EmojiButton = memo(function EmojiButton({ item, isSelected, onClick, onMouseEnter }: EmojiButtonProps) {
  return (
    <button
      role="option"
      aria-selected={isSelected}
      aria-label={`:${item.shortcode}:`}
      title={`:${item.shortcode}:`}
      data-selected={isSelected ? "true" : undefined}
      className={cn(
        "flex items-center justify-center w-8 h-8 rounded text-xl",
        "cursor-pointer hover:bg-accent",
        isSelected && "bg-accent ring-1 ring-ring"
      )}
      onClick={onClick}
      onMouseEnter={onMouseEnter}
    >
      <EmojiGlyph entry={item} />
    </button>
  )
})

function EmojiGridInner(
  { recent, all, clientRect, command }: EmojiGridProps,
  ref: React.ForwardedRef<SuggestionListRef>
) {
  const [selectedIndex, setSelectedIndex] = useState(0)
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const addEmojiHref = useAddCustomEmojiHref(workspaceId ?? "")
  const [gridFor, setGridFor] = useState<EmojiEntry[] | null>(null)
  const inGrid = gridFor === all
  const virtuosoRef = useRef<VirtuosoHandle>(null)
  const rangeRef = useRef<{ startIndex: number; endIndex: number } | null>(null)

  const [availableHeight, setAvailableHeight] = useState<number | null>(null)
  const { recentRef, footerRef, listHeight, showRecent } = useEmojiListFit(availableHeight, recent.length > 0)

  const visibleRecent = showRecent ? recent : EMPTY_RECENT

  const items = useMemo(() => [...visibleRecent, ...all], [visibleRecent, all])
  const layout = useMemo(() => buildGridLayout([visibleRecent.length, all.length], GRID_COLUMNS), [visibleRecent, all])
  const { total } = layout
  const [recentRowCount, allRowCount] = layout.sectionRowCounts

  useEffect(() => {
    setSelectedIndex(0)
    if (all.length > 0) {
      virtuosoRef.current?.scrollToIndex({ index: 0 })
    }
  }, [all])

  const scrollAllRowIfNeeded = (allRow: number) => {
    const range = rangeRef.current
    if (range && (allRow < range.startIndex || allRow > range.endIndex)) {
      virtuosoRef.current?.scrollToIndex({ index: allRow, align: allRow < range.startIndex ? "start" : "end" })
    }
  }

  const scrollAllRow = (allRow: number) => {
    virtuosoRef.current?.scrollToIndex({ index: allRow, align: "start" })
  }

  const ensureVisible = (index: number, force: boolean) => {
    const allRow = rowOf(index, layout) - recentRowCount
    if (allRow < 0) return
    if (force) scrollAllRow(allRow)
    else scrollAllRowIfNeeded(allRow)
  }

  const select = (index: number, force: boolean) => {
    if (!force && index === selectedIndex) return
    setSelectedIndex(index)
    ensureVisible(index, force)
  }

  const visibleRowCount = Math.max(1, Math.floor(listHeight / ROW_HEIGHT))

  const { refs, floatingStyles, isPositioned } = useFloating({
    placement: "bottom-start",
    middleware: [
      offset(4),
      flip(),
      shift({ padding: 8 }),
      size({
        padding: 8,
        apply({ availableHeight: available, elements }) {
          const next = Math.max(0, Math.round(available))
          elements.floating.style.maxHeight = `${next}px`
          setAvailableHeight((prev) => (prev === next ? prev : next))
        },
      }),
    ],
    whileElementsMounted: (reference, floating, update) =>
      autoUpdate(reference, floating, update, { animationFrame: true }),
  })

  useLayoutEffect(() => {
    if (clientRect) {
      refs.setReference({
        getBoundingClientRect: () => clientRect() ?? new DOMRect(),
      })
    }
  }, [clientRect, refs])

  useImperativeHandle(ref, () => ({
    onKeyDown: (event: KeyboardEvent) => {
      if (total === 0) return false

      switch (event.key) {
        case "ArrowUp":
        case "ArrowDown":
        case "ArrowLeft":
        case "ArrowRight": {
          const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight"
          if (horizontal && !inGrid) return false
          if (event.key === "ArrowLeft" && selectedIndex === 0) return false
          setGridFor(all)
          event.preventDefault()
          select(moveSelection(selectedIndex, event.key, layout, visibleRowCount), false)
          return true
        }
        case "Home":
        case "End": {
          if (!inGrid) return false
          event.preventDefault()
          select(moveSelection(selectedIndex, event.key, layout, visibleRowCount), true)
          return true
        }
        case "PageUp":
        case "PageDown": {
          setGridFor(all)
          event.preventDefault()
          select(moveSelection(selectedIndex, event.key, layout, visibleRowCount), true)
          return true
        }
        case "Tab":
        case "Enter": {
          event.preventDefault()
          const item = items[selectedIndex]
          if (item) command(item)
          return true
        }
        case "Escape":
          return true
        default:
          return false
      }
    },
  }))

  if (!clientRect || total === 0) return null

  const selectedEmoji = items[selectedIndex]

  return (
    <div
      ref={refs.setFloating}
      style={{
        ...floatingStyles,
        maxHeight: availableHeight ?? undefined,
        opacity: isPositioned ? undefined : 0,
      }}
      className="z-50 flex flex-col overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md pointer-events-auto w-[280px]"
      role="listbox"
      aria-label="Emoji picker"
      data-emoji-grid
    >
      {showRecent && (
        <div ref={recentRef} className="shrink-0 px-2 pt-2 pb-1">
          <p className="text-[10px] font-medium text-muted-foreground/70 uppercase tracking-wider px-0.5 mb-1">
            Recently used
          </p>
          <div className="grid gap-0.5" style={{ gridTemplateColumns: `repeat(${GRID_COLUMNS}, minmax(0, 1fr))` }}>
            {visibleRecent.map((item, itemIndex) => (
              <EmojiButton
                key={`recent-${item.shortcode}`}
                item={item}
                isSelected={itemIndex === selectedIndex}
                onClick={() => command(item)}
                onMouseEnter={() => setSelectedIndex(itemIndex)}
              />
            ))}
          </div>
        </div>
      )}
      {showRecent && all.length > 0 && <div className="shrink-0 border-t" />}
      <div className="shrink-0" style={{ height: all.length > 0 ? listHeight : 0 }}>
        {all.length > 0 && (
          <Virtuoso
            ref={virtuosoRef}
            totalCount={allRowCount}
            fixedItemHeight={ROW_HEIGHT}
            increaseViewportBy={ROW_HEIGHT * 3}
            rangeChanged={(range) => {
              rangeRef.current = range
            }}
            style={{ height: "100%" }}
            components={{ Header: VirtuosoPadding, Footer: VirtuosoPadding }}
            itemContent={(index) => {
              const { start, length } = layout.rows[recentRowCount + index]
              return (
                <div className="flex gap-0.5 px-2 pb-0.5">
                  {items.slice(start, start + length).map((item, colIndex) => {
                    const itemIndex = start + colIndex
                    return (
                      <EmojiButton
                        key={item.shortcode}
                        item={item}
                        isSelected={itemIndex === selectedIndex}
                        onClick={() => command(item)}
                        onMouseEnter={() => setSelectedIndex(itemIndex)}
                      />
                    )
                  })}
                </div>
              )
            }}
          />
        )}
      </div>
      {selectedEmoji && (
        <div
          ref={footerRef}
          className="flex shrink-0 items-center gap-2 border-t px-2 py-1.5 text-xs text-muted-foreground"
        >
          <span className="min-w-0 flex-1 truncate">
            <span className="mr-1.5">
              <EmojiGlyph entry={selectedEmoji} />
            </span>
            <span className="font-mono">:{selectedEmoji.shortcode}:</span>
          </span>
          {addEmojiHref && <AddCustomEmojiLink href={addEmojiHref} />}
        </div>
      )}
    </div>
  )
}

export const EmojiGrid = forwardRef(EmojiGridInner)
