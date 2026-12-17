import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, memo } from "react"
import { useFloating, offset, flip, shift, size, autoUpdate } from "@floating-ui/react"
import { GroupedVirtuoso, Virtuoso, type GroupedVirtuosoHandle } from "react-virtuoso"
import { cn } from "@/lib/utils"
import {
  DESKTOP_GRID_COLUMNS as GRID_COLUMNS,
  EMOJI_ROW_HEIGHT as ROW_HEIGHT,
  EMOJI_SECTION_HEADER_HEIGHT as HEADER_HEIGHT,
  buildGridLayout,
  buildPickerSections,
  sectionAtOffset,
  moveSelection,
  rowOf,
  type PickerSectionKey,
} from "@/lib/emoji-picker"
import { useEmojiListFit } from "@/hooks/use-emoji-list-fit"
import type { EmojiEntry } from "@threahq/types"
import { useParams } from "react-router-dom"
import { EmojiGlyph } from "@/components/workspace-emoji"
import { AddCustomEmojiLink } from "@/components/add-custom-emoji-link"
import { EmojiCategoryBar, EmojiSectionHeader, revealBelowStickyHeader } from "@/components/emoji-sections"
import { useAddCustomEmojiHref } from "@/hooks/use-custom-emoji"
import type { SuggestionListRef } from "./suggestion-list"

const VirtuosoPadding = () => <div className="h-2" />
const EMPTY_RECENT: EmojiEntry[] = []

export interface EmojiGridProps {
  recent: EmojiEntry[]
  all: EmojiEntry[]
  browsing: boolean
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
        isSelected && "bg-accent ring-1 ring-inset ring-ring"
      )}
      onClick={onClick}
      onMouseEnter={onMouseEnter}
    >
      <EmojiGlyph entry={item} />
    </button>
  )
})

function EmojiGridInner(
  { recent, all, browsing, clientRect, command }: EmojiGridProps,
  ref: React.ForwardedRef<SuggestionListRef>
) {
  const [selectedIndex, setSelectedIndex] = useState(0)
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const addEmojiHref = useAddCustomEmojiHref(workspaceId ?? "")
  const [gridFor, setGridFor] = useState<EmojiEntry[] | null>(null)
  const inGrid = gridFor === all
  const virtuosoRef = useRef<GroupedVirtuosoHandle>(null)

  const [availableHeight, setAvailableHeight] = useState<number | null>(null)
  const [spiedKey, setSpiedKey] = useState<PickerSectionKey | null>(null)
  const { recentRef, barRef, footerRef, listHeight, showRecent } = useEmojiListFit(
    availableHeight,
    !browsing && recent.length > 0
  )

  const visibleRecent = showRecent ? recent : EMPTY_RECENT
  const sections = useMemo(() => (browsing ? buildPickerSections(all, recent) : null), [browsing, all, recent])

  const items = useMemo(
    () => (sections ? sections.flatMap((section) => section.entries) : [...visibleRecent, ...all]),
    [sections, visibleRecent, all]
  )
  const layout = useMemo(
    () =>
      buildGridLayout(
        sections ? sections.map((section) => section.entries.length) : [visibleRecent.length, all.length],
        GRID_COLUMNS
      ),
    [sections, visibleRecent, all]
  )
  const { total } = layout
  const pinnedRowCount = sections ? 0 : layout.sectionRowCounts[0]
  const listRowCount = layout.rows.length - pinnedRowCount
  const stickyHeaderHeight = sections ? HEADER_HEIGHT : 0
  const activeKey = sections?.find((section) => section.key === spiedKey)?.key ?? sections?.[0]?.key

  useEffect(() => {
    setSelectedIndex(0)
    setSpiedKey(null)
    if (all.length > 0) {
      virtuosoRef.current?.scrollToIndex({ index: 0 })
    }
  }, [all])

  const ensureVisible = (index: number, force: boolean) => {
    const listRow = rowOf(index, layout) - pinnedRowCount
    if (listRow < 0) return
    if (force) {
      virtuosoRef.current?.scrollToIndex({ index: listRow, align: "start" })
    } else {
      virtuosoRef.current?.scrollIntoView({
        index: listRow,
        calculateViewLocation: revealBelowStickyHeader(stickyHeaderHeight),
      })
    }
  }

  const jumpToSection = (sectionIndex: number) => {
    if (!sections) return
    setSpiedKey(sections[sectionIndex].key)
    setGridFor(all)
    setSelectedIndex(layout.sectionStarts[sectionIndex])
    virtuosoRef.current?.scrollToIndex({ groupIndex: sectionIndex, align: "start" })
  }

  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    if (!sections) return
    const { scrollTop, clientHeight, scrollHeight } = event.currentTarget
    const atBottom = scrollTop + clientHeight >= scrollHeight - 1
    const index = atBottom
      ? sections.length - 1
      : sectionAtOffset(scrollTop + 1, layout.sectionRowCounts, ROW_HEIGHT, HEADER_HEIGHT)
    setSpiedKey(sections[index].key)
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

  const renderRow = (index: number) => {
    const { start, length } = layout.rows[pinnedRowCount + index]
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
  }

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
      {sections && (
        <div ref={barRef} className="shrink-0 pt-1">
          <EmojiCategoryBar
            sections={sections}
            activeKey={activeKey}
            disabled={false}
            isMobile={false}
            workspaceId={workspaceId ?? ""}
            onJump={jumpToSection}
          />
        </div>
      )}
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
      <div className="shrink-0" style={{ height: listRowCount > 0 ? listHeight : 0 }}>
        {sections ? (
          <GroupedVirtuoso
            key="sections"
            ref={virtuosoRef}
            groupCounts={layout.sectionRowCounts}
            fixedItemHeight={ROW_HEIGHT}
            fixedGroupHeight={HEADER_HEIGHT}
            increaseViewportBy={ROW_HEIGHT * 3}
            style={{ height: "100%" }}
            components={{ Footer: VirtuosoPadding }}
            onScroll={handleScroll}
            groupContent={(sectionIndex) => (
              <EmojiSectionHeader
                sectionKey={sections[sectionIndex].key}
                height={HEADER_HEIGHT}
                className="bg-popover px-2.5"
              />
            )}
            itemContent={renderRow}
          />
        ) : (
          listRowCount > 0 && (
            <Virtuoso
              key="results"
              ref={virtuosoRef}
              totalCount={listRowCount}
              fixedItemHeight={ROW_HEIGHT}
              increaseViewportBy={ROW_HEIGHT * 3}
              style={{ height: "100%" }}
              components={{ Header: VirtuosoPadding, Footer: VirtuosoPadding }}
              itemContent={renderRow}
            />
          )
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
