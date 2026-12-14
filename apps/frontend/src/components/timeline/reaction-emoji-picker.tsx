import { useState, useMemo, useCallback, useRef, useEffect, memo } from "react"
import { Search, SmilePlus } from "lucide-react"
import { GroupedVirtuoso, Virtuoso, type CalculateViewLocation, type GroupedVirtuosoHandle } from "react-virtuoso"
import { Button } from "@/components/ui/button"
import { LazyPopover } from "@/components/ui/lazy-overlay"
import { PopoverContent } from "@/components/ui/popover"
import { Drawer, DrawerContent, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { useInputMode } from "@/hooks/use-input-mode"
import { useWorkspaceFromStore } from "@/stores/workspace-store"
import { cn } from "@/lib/utils"
import {
  DESKTOP_GRID_COLUMNS,
  EMOJI_LIST_MAX_HEIGHT,
  EMOJI_LIST_MIN_HEIGHT,
  EMOJI_POPOVER_MIN_HEIGHT,
  EMOJI_ROW_HEIGHT,
  MAX_RECENTLY_USED_ROWS,
  buildGridLayout,
  buildPickerSections,
  moveSelection,
  pickRecentlyUsed,
  searchRecentFirst,
  rowOf,
  sectionAtOffset,
  sortByDefaultOrder,
  type PickerSection,
  type PickerSectionKey,
} from "@/lib/emoji-picker"
import type { EmojiEntry } from "@threahq/types"
import { EmojiGlyph, answersTo, deletedEmojiEntries, withEmojiImages } from "@/components/workspace-emoji"
import { WorkspaceIcon } from "@/components/workspace-icon"
import { AddCustomEmojiLink } from "@/components/add-custom-emoji-link"
import { useAddCustomEmojiHref } from "@/hooks/use-custom-emoji"

const MOBILE_EMOJI_SIZE = 44
const MOBILE_ROW_HEIGHT = 46
const DESKTOP_HEADER_HEIGHT = 24
const MOBILE_HEADER_HEIGHT = 28
const MobileVirtuosoPadding = () => <div className="h-1" />
const DesktopVirtuosoPadding = () => <div className="h-2" />
const MAX_MOBILE_COLUMNS = 8
const INACTIVE_EMOJI_TAB_GREYED = "grayscale opacity-60"
const INACTIVE_WORKSPACE_ICON_KEEPS_COLOUR = "opacity-80"

const SECTION_LABELS: Record<PickerSectionKey, string> = {
  recent: "Recently used",
  smileys: "Smileys & emotion",
  people: "People & body",
  animals: "Animals & nature",
  food: "Food & drink",
  travel: "Travel & places",
  activities: "Activities",
  objects: "Objects",
  symbols: "Symbols",
  flags: "Flags",
  custom: "Custom",
}

const SECTION_GLYPHS: Record<Exclude<PickerSectionKey, "custom">, string> = {
  recent: "🕘",
  smileys: "😀",
  people: "👋",
  animals: "🐶",
  food: "🍔",
  travel: "✈️",
  activities: "⚽",
  objects: "💡",
  symbols: "❤️",
  flags: "🏳️",
}

interface ReactionEmojiPickerProps {
  workspaceId: string
  onSelect: (emoji: string) => void
  trigger?: React.ReactElement
  triggerClassName?: string
  activeShortcodes?: Set<string>
  allReactionShortcodes?: Set<string>
  open?: boolean
  onOpenChange?: (open: boolean) => void
  builtInOnly?: boolean
}

interface EmojiButtonProps {
  item: EmojiEntry
  isSelected: boolean
  isActive: boolean
  isMobile: boolean
  onClick: () => void
  onMouseEnter: () => void
}

const EmojiButton = memo(function EmojiButton({
  item,
  isSelected,
  isActive,
  isMobile,
  onClick,
  onMouseEnter,
}: EmojiButtonProps) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={isSelected}
      aria-label={`:${item.shortcode}:`}
      title={`:${item.shortcode}:`}
      data-selected={isSelected ? "true" : undefined}
      className={cn(
        "flex items-center justify-center rounded cursor-pointer",
        isMobile
          ? "w-full h-11 text-2xl active:scale-90 transition-transform duration-75"
          : "w-8 h-8 text-xl hover:bg-accent active:bg-accent",
        isSelected && !isMobile && "bg-accent ring-1 ring-ring",
        isActive && "bg-primary/10 ring-1 ring-primary/30 rounded-lg"
      )}
      onClick={onClick}
      onMouseEnter={onMouseEnter}
    >
      <EmojiGlyph entry={item} />
    </button>
  )
})

function CategoryBar({
  sections,
  activeKey,
  disabled,
  isMobile,
  workspaceId,
  onJump,
}: {
  sections: PickerSection[]
  activeKey: PickerSectionKey | undefined
  disabled: boolean
  isMobile: boolean
  workspaceId: string
  onJump: (sectionIndex: number) => void
}) {
  const iconKey = useWorkspaceFromStore(workspaceId)?.iconKey
  return (
    <div
      role="group"
      aria-label="Emoji categories"
      className={cn(
        "flex shrink-0 transition-opacity",
        isMobile ? "border-t px-2" : "border-b px-1.5 pb-1",
        disabled && "opacity-40"
      )}
    >
      {sections.map(({ key }, index) => {
        const active = !disabled && key === activeKey
        return (
          <button
            key={key}
            type="button"
            aria-label={SECTION_LABELS[key]}
            title={SECTION_LABELS[key]}
            aria-current={active ? "true" : undefined}
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onJump(index)}
            className={cn(
              "group relative flex flex-1 items-center justify-center rounded-md outline-none",
              "hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none",
              "after:absolute after:inset-x-1.5 after:h-0.5 after:rounded-full",
              isMobile ? "h-10 text-xl after:top-0" : "h-7 text-[15px] after:bottom-0",
              active && "after:bg-primary"
            )}
          >
            <span
              aria-hidden
              className={cn(
                "flex transition",
                !active &&
                  "group-hover:grayscale-0 group-hover:opacity-100 group-focus-visible:grayscale-0 group-focus-visible:opacity-100",
                !active && (key === "custom" ? INACTIVE_WORKSPACE_ICON_KEEPS_COLOUR : INACTIVE_EMOJI_TAB_GREYED)
              )}
            >
              {key === "custom" ? (
                <WorkspaceIcon workspaceId={workspaceId} iconKey={iconKey} size={isMobile ? 22 : 16} />
              ) : (
                withEmojiImages(SECTION_GLYPHS[key])
              )}
            </span>
          </button>
        )
      })}
    </div>
  )
}

function EmojiGridContent({
  workspaceId,
  emojis,
  emojiWeights,
  activeShortcodes,
  allReactionShortcodes,
  search,
  setSearch,
  selectedIndex,
  setSelectedIndex,
  onSelect,
  onClose,
  searchInputRef,
  open,
  isMobile,
  addEmojiFor,
}: {
  workspaceId: string
  emojis: EmojiEntry[]
  emojiWeights: Record<string, number>
  activeShortcodes: Set<string>
  allReactionShortcodes: Set<string>
  search: string
  setSearch: (s: string) => void
  selectedIndex: number
  setSelectedIndex: (i: number) => void
  onSelect: (item: EmojiEntry) => void
  onClose: () => void
  searchInputRef: React.RefObject<HTMLInputElement | null>
  open: boolean
  isMobile: boolean
  addEmojiFor: string | null
}) {
  const [columns, setColumns] = useState(isMobile ? MAX_MOBILE_COLUMNS : DESKTOP_GRID_COLUMNS)
  const [spiedKey, setSpiedKey] = useState<PickerSectionKey | null>(null)
  const addHref = useAddCustomEmojiHref(addEmojiFor ?? "")
  const addEmojiHref = addEmojiFor === null ? null : addHref
  const rowHeight = isMobile ? MOBILE_ROW_HEIGHT : EMOJI_ROW_HEIGHT
  const headerHeight = isMobile ? MOBILE_HEADER_HEIGHT : DESKTOP_HEADER_HEIGHT
  const virtuosoRef = useRef<GroupedVirtuosoHandle>(null)
  const mobileContainerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!isMobile || !mobileContainerRef.current) return
    const el = mobileContainerRef.current
    const measure = () => {
      const width = el.clientWidth ?? 0
      if (width > 0) {
        const cols = Math.min(MAX_MOBILE_COLUMNS, Math.max(5, Math.floor(width / MOBILE_EMOJI_SIZE)))
        setColumns(cols)
      }
    }
    requestAnimationFrame(measure)
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [isMobile, open])

  const activeEmojis = useMemo(() => {
    const reacted = emojis.filter((e) => answersTo(e, allReactionShortcodes))
    return [...reacted, ...deletedEmojiEntries(emojis, activeShortcodes)]
  }, [emojis, allReactionShortcodes, activeShortcodes])

  const recent = useMemo(
    () => pickRecentlyUsed(emojis, emojiWeights, columns * MAX_RECENTLY_USED_ROWS),
    [emojis, emojiWeights, columns]
  )
  const sections = useMemo(() => buildPickerSections(emojis, recent), [emojis, recent])
  const searching = search !== ""
  const items = useMemo(
    () =>
      searching
        ? searchRecentFirst(recent, sortByDefaultOrder(emojis), search)
        : sections.flatMap((section) => section.entries),
    [searching, recent, emojis, search, sections]
  )
  const layout = useMemo(
    () => buildGridLayout(searching ? [items.length] : sections.map((s) => s.entries.length), columns),
    [searching, items, sections, columns]
  )
  const { total } = layout
  const activeKey = sections.find((s) => s.key === spiedKey)?.key ?? sections[0]?.key

  useEffect(() => {
    setSelectedIndex(0)
    setSpiedKey(null)
    if (open && total > 0) {
      virtuosoRef.current?.scrollToIndex({ index: 0 })
    }
  }, [total, open, setSelectedIndex])

  const stickyHeaderHeight = searching ? 0 : headerHeight
  const calculateViewLocation: CalculateViewLocation = ({
    itemTop,
    itemBottom,
    viewportTop,
    viewportBottom,
    locationParams,
  }) => {
    if (itemTop < viewportTop + stickyHeaderHeight) return { ...locationParams, align: "start" }
    if (itemBottom > viewportBottom) return { ...locationParams, align: "end" }
    return null
  }

  const revealSelection = (index: number) => {
    virtuosoRef.current?.scrollIntoView({ index: rowOf(index, layout), calculateViewLocation })
  }

  const jumpToSection = (sectionIndex: number) => {
    setSpiedKey(sections[sectionIndex].key)
    setSelectedIndex(layout.sectionStarts[sectionIndex])
    virtuosoRef.current?.scrollToIndex({ groupIndex: sectionIndex, align: "start" })
  }

  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    if (searching || sections.length === 0) return
    const { scrollTop, clientHeight, scrollHeight } = event.currentTarget
    const atBottom = scrollTop + clientHeight >= scrollHeight - 1
    const index = atBottom
      ? sections.length - 1
      : sectionAtOffset(scrollTop + 1, layout.sectionRowCounts, rowHeight, headerHeight)
    setSpiedKey(sections[index].key)
  }

  const visibleRowCount = Math.floor(EMOJI_LIST_MAX_HEIGHT / rowHeight)

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (total === 0) return

    switch (event.key) {
      case "ArrowUp":
      case "ArrowDown":
      case "ArrowLeft":
      case "ArrowRight":
      case "Home":
      case "End":
      case "PageUp":
      case "PageDown": {
        event.preventDefault()
        const next = moveSelection(selectedIndex, event.key, layout, visibleRowCount)
        setSelectedIndex(next)
        revealSelection(next)
        break
      }
      case "Enter":
      case "Tab": {
        event.preventDefault()
        const item = items[selectedIndex]
        if (item) onSelect(item)
        break
      }
      case "Escape": {
        event.preventDefault()
        onClose()
        break
      }
    }
  }

  const selectedEmoji: EmojiEntry | undefined = items[selectedIndex]

  const renderRow = (rowIndex: number) => {
    const { start, length } = layout.rows[rowIndex]
    return (
      <div
        className={isMobile ? "grid gap-0.5 px-4 pb-0.5" : "flex gap-0.5 px-2 pb-0.5"}
        style={isMobile ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}
      >
        {items.slice(start, start + length).map((item, colIndex) => {
          const itemIndex = start + colIndex
          return (
            <EmojiButton
              key={item.shortcode}
              item={item}
              isSelected={itemIndex === selectedIndex}
              isActive={activeShortcodes.has(item.shortcode)}
              isMobile={isMobile}
              onClick={() => onSelect(item)}
              onMouseEnter={() => setSelectedIndex(itemIndex)}
            />
          )
        })}
      </div>
    )
  }

  const Padding = isMobile ? MobileVirtuosoPadding : DesktopVirtuosoPadding
  const list = searching ? (
    <Virtuoso
      key="results"
      ref={virtuosoRef}
      totalCount={layout.rows.length}
      fixedItemHeight={rowHeight}
      increaseViewportBy={rowHeight * 3}
      style={{ height: "100%" }}
      components={{ Header: Padding, Footer: Padding }}
      role="listbox"
      aria-label="Emoji picker"
      itemContent={renderRow}
    />
  ) : (
    <GroupedVirtuoso
      key="sections"
      ref={virtuosoRef}
      groupCounts={layout.sectionRowCounts}
      fixedItemHeight={rowHeight}
      fixedGroupHeight={headerHeight}
      increaseViewportBy={rowHeight * 3}
      style={{ height: "100%" }}
      components={{ Footer: Padding }}
      role="listbox"
      aria-label="Emoji picker"
      onScroll={handleScroll}
      groupContent={(sectionIndex) => (
        <div
          className={cn(
            "flex items-end pb-1 text-xs font-medium text-muted-foreground",
            isMobile ? "bg-background px-4" : "bg-popover px-2.5"
          )}
          style={{ height: headerHeight }}
        >
          {SECTION_LABELS[sections[sectionIndex].key]}
        </div>
      )}
      itemContent={renderRow}
    />
  )

  const emptyState = (
    <div className="flex items-center justify-center h-full text-sm text-muted-foreground p-2">No emojis found</div>
  )

  const categoryBar = sections.length > 0 && (
    <CategoryBar
      sections={sections}
      activeKey={activeKey}
      disabled={searching}
      isMobile={isMobile}
      workspaceId={workspaceId}
      onJump={jumpToSection}
    />
  )

  const reactionsBlock = activeEmojis.length > 0 && !searching && (
    <div className={isMobile ? "px-4 pb-2" : "shrink-0 px-2 pb-1"}>
      <p
        className={cn(
          "text-[10px] font-medium uppercase tracking-wider",
          isMobile ? "text-muted-foreground/60 mb-1.5" : "text-muted-foreground/70 px-0.5 mb-1"
        )}
      >
        Reactions
      </p>
      <div
        className={isMobile ? "grid gap-1" : "flex gap-0.5 flex-wrap"}
        style={isMobile ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}
      >
        {activeEmojis.map((item) => (
          <EmojiButton
            key={item.shortcode}
            item={item}
            isSelected={false}
            isActive={activeShortcodes.has(item.shortcode)}
            isMobile={isMobile}
            onClick={() => onSelect(item)}
            onMouseEnter={() => {}}
          />
        ))}
      </div>
    </div>
  )

  if (isMobile) {
    return (
      <>
        <div className="px-4 pt-3 pb-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground/50" />
            <input
              ref={searchInputRef}
              type="text"
              placeholder="Search emoji..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setSelectedIndex(0)
              }}
              className="w-full rounded-full bg-muted/60 pl-9 pr-4 py-2 text-sm outline-none placeholder:text-muted-foreground/50 focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>
        </div>

        {reactionsBlock}

        <div ref={mobileContainerRef} style={{ height: "min(55dvh, 360px)" }}>
          {total === 0 ? emptyState : list}
        </div>
        {addEmojiHref && (
          <div className="flex justify-end border-t px-4">
            <AddCustomEmojiLink href={addEmojiHref} onClick={onClose} className="flex min-h-11 items-center text-sm" />
          </div>
        )}
        {categoryBar}
      </>
    )
  }

  return (
    <>
      <div className="shrink-0 px-2 pt-2 pb-1">
        <input
          ref={searchInputRef}
          type="text"
          placeholder="Search emoji..."
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setSelectedIndex(0)
          }}
          onKeyDown={handleKeyDown}
          className="w-full rounded-md border bg-transparent px-2.5 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
        />
      </div>

      {categoryBar}

      {reactionsBlock}

      {total === 0 ? (
        <div style={{ height: EMOJI_LIST_MAX_HEIGHT }}>{emptyState}</div>
      ) : (
        <div style={{ flex: "0 1 auto", flexBasis: EMOJI_LIST_MAX_HEIGHT, minHeight: EMOJI_LIST_MIN_HEIGHT }}>
          {list}
        </div>
      )}

      {(selectedEmoji || addEmojiHref) && (
        <div className="flex shrink-0 items-center gap-2 border-t px-2 py-1.5 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">
            {selectedEmoji && (
              <>
                <span className="mr-1.5">
                  <EmojiGlyph entry={selectedEmoji} />
                </span>
                <span className="font-mono">:{selectedEmoji.shortcode}:</span>
              </>
            )}
          </span>
          {addEmojiHref && <AddCustomEmojiLink href={addEmojiHref} onClick={onClose} />}
        </div>
      )}
    </>
  )
}

const EMPTY_SET = new Set<string>()

export const ReactionEmojiPicker = memo(function ReactionEmojiPicker({
  workspaceId,
  onSelect,
  trigger,
  triggerClassName,
  activeShortcodes = EMPTY_SET,
  allReactionShortcodes = EMPTY_SET,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  builtInOnly = false,
}: ReactionEmojiPickerProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isControlled = controlledOpen !== undefined
  const open = isControlled ? controlledOpen : uncontrolledOpen
  const setOpen = isControlled ? (v: boolean) => controlledOnOpenChange?.(v) : setUncontrolledOpen
  const [search, setSearch] = useState("")
  const [selectedIndex, setSelectedIndex] = useState(0)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const { emojis: workspaceEmojis, emojiWeights } = useWorkspaceEmoji(workspaceId)
  const emojis = useMemo(
    () => (builtInOnly ? workspaceEmojis.filter((e) => e.type !== "custom") : workspaceEmojis),
    [builtInOnly, workspaceEmojis]
  )
  const useDrawer = useInputMode() === "touch"

  const handleSelect = useCallback(
    (item: EmojiEntry) => {
      onSelect(item.emoji)
      if (useDrawer && activeShortcodes.has(item.shortcode)) {
        return
      }
      setOpen(false)
      setSearch("")
      setSelectedIndex(0)
    },
    [onSelect, useDrawer, activeShortcodes]
  )

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    setOpen(nextOpen)
    if (!nextOpen) {
      setSearch("")
      setSelectedIndex(0)
    }
  }, [])

  const handleClose = useCallback(() => {
    setOpen(false)
    setSearch("")
    setSelectedIndex(0)
  }, [])

  const focusSearch = useCallback(() => {
    requestAnimationFrame(() => {
      searchInputRef.current?.focus()
    })
  }, [])

  const triggerElement = trigger ?? (
    <Button
      variant="outline"
      size="icon"
      className={cn("h-6 w-6 shadow-sm hover:border-primary/30 text-muted-foreground shrink-0", triggerClassName)}
      aria-label="Add reaction"
    >
      <SmilePlus className="h-3.5 w-3.5" />
    </Button>
  )

  const gridContent = (
    <EmojiGridContent
      workspaceId={workspaceId}
      emojis={emojis}
      emojiWeights={emojiWeights}
      activeShortcodes={activeShortcodes}
      allReactionShortcodes={allReactionShortcodes}
      search={search}
      setSearch={setSearch}
      selectedIndex={selectedIndex}
      setSelectedIndex={setSelectedIndex}
      onSelect={handleSelect}
      onClose={handleClose}
      searchInputRef={searchInputRef}
      open={open}
      isMobile={useDrawer}
      addEmojiFor={builtInOnly ? null : workspaceId}
    />
  )

  if (useDrawer) {
    return (
      <Drawer open={open} onOpenChange={handleOpenChange}>
        {!isControlled && <DrawerTrigger asChild>{triggerElement}</DrawerTrigger>}
        <DrawerContent className="max-h-[85dvh]">
          <DrawerTitle className="sr-only">Pick an emoji</DrawerTitle>
          {gridContent}
          <div className="pb-[max(8px,env(safe-area-inset-bottom))]" />
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <LazyPopover open={open} onOpenChange={handleOpenChange} trigger={triggerElement}>
      <PopoverContent
        align="end"
        side="top"
        className="flex w-[280px] flex-col overflow-hidden p-0"
        style={{ maxHeight: `max(var(--radix-popover-content-available-height), ${EMOJI_POPOVER_MIN_HEIGHT}px)` }}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          focusSearch()
        }}
      >
        {gridContent}
      </PopoverContent>
    </LazyPopover>
  )
})
