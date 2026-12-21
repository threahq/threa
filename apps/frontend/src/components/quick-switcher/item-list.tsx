import { useEffect, useRef } from "react"
import { Link } from "react-router-dom"
import { Archive, Check } from "@/components/icons"
import { cn } from "@/lib/utils"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { MentionIndicator } from "@/components/mention-indicator"
import { EmojiText } from "@/components/workspace-emoji"
import { useLongPress } from "@/hooks/use-long-press"
import { useTouchCapable } from "@/hooks/use-touch-capable"
import { URGENCY_COLORS } from "@/components/layout/sidebar/config"
import type { QuickSwitcherItem } from "./types"

export interface ItemListSelection {
  enabled: boolean
  selectedIds: Set<string>
  onToggle: (id: string) => void
}

interface ItemListProps {
  items: QuickSwitcherItem[]
  selectedIndex: number
  onSelectIndex: (index: number) => void
  onSelectItem: (item: QuickSwitcherItem, withModifier: boolean) => void
  isLoading?: boolean
  emptyMessage?: string
  selection?: ItemListSelection
}

function SelectionToggle({ checked, large }: { checked: boolean; large?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-content-center border transition-colors",
        large ? "h-7 w-7 rounded-control" : "h-4 w-4 rounded-full",
        checked ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40 bg-transparent"
      )}
    >
      {checked && <Check className={large ? "h-3.5 w-3.5" : "h-2.5 w-2.5"} strokeWidth={3} />}
    </span>
  )
}

export function ItemList({
  items,
  selectedIndex,
  onSelectIndex,
  onSelectItem,
  isLoading,
  emptyMessage,
  selection,
}: ItemListProps) {
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (listRef.current && selectedIndex >= 0) {
      const selectedElement = listRef.current.querySelector(`[data-index="${selectedIndex}"]`)
      selectedElement?.scrollIntoView({ block: "nearest" })
    }
  }, [selectedIndex])

  if (isLoading) {
    return <div className="py-6 text-center text-sm text-muted-foreground">Loading...</div>
  }

  if (items.length === 0 && emptyMessage) {
    return <div className="py-6 text-center text-sm text-muted-foreground">{emptyMessage}</div>
  }

  if (items.length === 0) {
    return null
  }

  const groups = items.reduce(
    (acc, item, index) => {
      const group = item.group ?? ""
      if (!acc[group]) {
        acc[group] = []
      }
      acc[group].push({ item, index })
      return acc
    },
    {} as Record<string, Array<{ item: QuickSwitcherItem; index: number }>>
  )

  const selectionEnabled = selection?.enabled ?? false

  const focusOptionFrom = (currentIndex: number, to: "next" | "prev" | "first" | "last") => {
    const list = listRef.current
    if (!list) return
    const options = Array.from(list.querySelectorAll<HTMLElement>("[data-index]"))
    if (options.length === 0) return
    const pos = options.findIndex((el) => el.dataset.index === String(currentIndex))
    const target = {
      next: Math.min(pos + 1, options.length - 1),
      prev: Math.max(pos - 1, 0),
      first: 0,
      last: options.length - 1,
    }[to]
    options[target]?.focus()
  }

  const handleSelectionKeyDown = (e: React.KeyboardEvent, index: number, itemId: string) => {
    switch (e.key) {
      case "Enter":
      case " ":
        e.preventDefault()
        e.stopPropagation()
        selection?.onToggle(itemId)
        break
      case "ArrowDown":
        e.preventDefault()
        e.stopPropagation()
        focusOptionFrom(index, "next")
        break
      case "ArrowUp":
        e.preventDefault()
        e.stopPropagation()
        focusOptionFrom(index, "prev")
        break
      case "Home":
        e.preventDefault()
        e.stopPropagation()
        focusOptionFrom(index, "first")
        break
      case "End":
        e.preventDefault()
        e.stopPropagation()
        focusOptionFrom(index, "last")
        break
    }
  }

  const handleClick = (e: React.MouseEvent, item: QuickSwitcherItem) => {
    if (selectionEnabled) {
      e.preventDefault()
      selection?.onToggle(item.id)
      return
    }
    const isModifier = e.metaKey || e.ctrlKey
    if (isModifier && item.href) {
      return
    }
    e.preventDefault()
    onSelectItem(item, isModifier)
  }

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-multiselectable={selectionEnabled || undefined}
      className="max-h-[400px] overflow-y-auto p-2 max-sm:max-h-none max-sm:flex-1 max-sm:min-h-0"
    >
      {Object.entries(groups).map(([groupName, groupItems]) => (
        <div key={groupName || "_ungrouped"} role="group" aria-label={groupName || undefined} className="mb-1">
          {groupName && <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{groupName}</div>}
          {groupItems.map(({ item, index }) => (
            <ItemRow
              key={item.id}
              item={item}
              index={index}
              isHighlighted={index === selectedIndex}
              isChecked={selection?.selectedIds.has(item.id) ?? false}
              selectionEnabled={selectionEnabled}
              onSelectIndex={onSelectIndex}
              onClick={handleClick}
              onSelectionKeyDown={handleSelectionKeyDown}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

function ItemRow({
  item,
  index,
  isHighlighted,
  isChecked,
  selectionEnabled,
  onSelectIndex,
  onClick,
  onSelectionKeyDown,
}: {
  item: QuickSwitcherItem
  index: number
  isHighlighted: boolean
  isChecked: boolean
  selectionEnabled: boolean
  onSelectIndex: (index: number) => void
  onClick: (e: React.MouseEvent, item: QuickSwitcherItem) => void
  onSelectionKeyDown: (e: React.KeyboardEvent, index: number, itemId: string) => void
}) {
  const Icon = item.icon
  const touchCapable = useTouchCapable()

  const suppressClicksUntilRef = useRef(0)

  const longPress = useLongPress({
    enabled: touchCapable && !selectionEnabled && !!item.onLongPress,
    triggerOnTouchEnd: true,
    onLongPress: () => {
      suppressClicksUntilRef.current = Date.now() + 750
      item.onLongPress?.()
    },
  })

  let rowTabIndex: number | undefined
  if (selectionEnabled) rowTabIndex = isHighlighted ? 0 : -1
  const iconFallback = Icon ? <Icon className="h-3.5 w-3.5 opacity-60" /> : item.label.slice(0, 1).toUpperCase()

  const hasUnread = (item.unreadCount ?? 0) > 0
  const urgency = item.urgency ?? "quiet"
  const showUrgencyStrip = urgency !== "quiet"

  let leadingVisual: React.ReactNode = null
  if (selectionEnabled) {
    leadingVisual = <SelectionToggle checked={isChecked} large={!!item.avatarUrl} />
  } else if (item.avatarUrl) {
    leadingVisual = (
      <Avatar className="h-7 w-7 rounded-control">
        <AvatarImage src={item.avatarUrl} alt={item.label} />
        <AvatarFallback className="rounded-control">{iconFallback}</AvatarFallback>
      </Avatar>
    )
  } else if (Icon) {
    leadingVisual = <Icon className="h-4 w-4 opacity-50" />
  }

  const itemContent = (
    <>
      {showUrgencyStrip && (
        <div
          className="w-1 flex-shrink-0 rounded-l-control transition-colors duration-300"
          style={{ backgroundColor: URGENCY_COLORS[urgency] }}
        />
      )}
      <div className="flex items-center gap-3 flex-1 min-w-0 px-3 py-3">
        {leadingVisual}
        <div className="flex flex-col flex-1 min-w-0">
          <span className="flex min-w-0 items-center gap-1.5">
            {item.archived && (
              <Archive role="img" aria-label="Archived" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            )}
            <span
              className={cn(
                "truncate",
                hasUnread ? "font-semibold" : "font-normal",
                item.archived && "text-muted-foreground"
              )}
            >
              <EmojiText>{item.label}</EmojiText>
            </span>
          </span>
          {item.description && <span className="text-xs text-muted-foreground truncate">{item.description}</span>}
        </div>
        {(item.mentionCount ?? 0) > 0 && <MentionIndicator count={item.mentionCount!} className="ml-auto" />}
        {!selectionEnabled && item.contextMenu && (
          <div
            className="shrink-0"
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
            onTouchStart={(e) => e.stopPropagation()}
          >
            {item.contextMenu}
          </div>
        )}
      </div>
    </>
  )

  const className = cn(
    "group reveal-host relative flex select-none items-stretch rounded-control text-sm outline-none transition-colors",
    selectionEnabled ? "cursor-pointer" : "cursor-default",
    isChecked && "bg-primary/[0.07] ring-1 ring-primary/45 ring-inset",
    !isChecked && selectionEnabled && "hover:bg-muted focus:bg-muted",
    !isChecked && !selectionEnabled && (isHighlighted ? "bg-muted" : "hover:bg-muted"),
    longPress.isPressed && "bg-muted"
  )

  if (item.href && !selectionEnabled) {
    return (
      <Link
        to={item.href}
        role="option"
        aria-selected={isHighlighted}
        data-index={index}
        className={className}
        onPointerMove={() => onSelectIndex(index)}
        onClick={(e) => {
          if (suppressClicksUntilRef.current > Date.now()) {
            e.preventDefault()
            e.stopPropagation()
            return
          }
          onClick(e, item)
        }}
        onTouchStart={longPress.handlers.onTouchStart}
        onTouchEnd={longPress.handlers.onTouchEnd}
        onTouchMove={longPress.handlers.onTouchMove}
        onTouchCancel={longPress.handlers.onTouchCancel}
        onContextMenu={longPress.handlers.onContextMenu}
      >
        {itemContent}
      </Link>
    )
  }

  return (
    <div
      role="option"
      aria-selected={selectionEnabled ? isChecked : isHighlighted}
      data-index={index}
      tabIndex={rowTabIndex}
      className={className}
      onPointerMove={selectionEnabled ? undefined : () => onSelectIndex(index)}
      onFocus={selectionEnabled ? () => onSelectIndex(index) : undefined}
      onClick={(e) => onClick(e, item)}
      onKeyDown={selectionEnabled ? (e) => onSelectionKeyDown(e, index, item.id) : undefined}
      onTouchStart={longPress.handlers.onTouchStart}
      onTouchEnd={longPress.handlers.onTouchEnd}
      onTouchMove={longPress.handlers.onTouchMove}
      onTouchCancel={longPress.handlers.onTouchCancel}
      onContextMenu={longPress.handlers.onContextMenu}
    >
      {itemContent}
    </div>
  )
}
