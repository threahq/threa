import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react"
import { useFloating, offset, flip, shift, autoUpdate, type Placement } from "@floating-ui/react"
import { cn } from "@/lib/utils"

export interface SuggestionListRef {
  onKeyDown: (event: KeyboardEvent) => boolean
}

export interface SuggestionListProps<T> {
  items: T[]
  clientRect: (() => DOMRect | null) | null
  command: (item: T) => void
  getKey: (item: T) => string
  ariaLabel: string
  width?: string
  renderItem: (item: T) => ReactNode
  placement?: Placement
  emptyState?: ReactNode
  highlightResetKey?: string
  deferSelection?: boolean
}

function SuggestionListInner<T>(
  {
    items,
    clientRect,
    command,
    getKey,
    ariaLabel,
    width = "w-64",
    renderItem,
    placement = "bottom-start",
    emptyState,
    highlightResetKey,
    deferSelection = false,
  }: SuggestionListProps<T>,
  ref: React.ForwardedRef<SuggestionListRef>
) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const selectedKeyRef = useRef<string | null>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])

  const keys = items.map(getKey)
  const indexOfKey = (key: string | null) => {
    const explicitIndex = key === null ? -1 : keys.indexOf(key)
    return deferSelection && explicitIndex < 0 ? -1 : Math.max(0, explicitIndex)
  }
  const selectedIndex = indexOfKey(selectedKey)
  const keysRef = useRef<string[]>(keys)
  keysRef.current = keys
  const keySignature = keys.join("\u0000")
  const arm = (key: string | null) => {
    selectedKeyRef.current = key
    setSelectedKey(key)
  }

  const followsKey = highlightResetKey !== undefined

  useEffect(() => {
    if (followsKey) return
    arm(null)
  }, [items, followsKey])

  useEffect(() => {
    if (!followsKey) return
    arm(null)
  }, [highlightResetKey, followsKey])

  useEffect(() => {
    if (!followsKey) return
    const prev = selectedKeyRef.current
    arm(prev !== null && keysRef.current.includes(prev) ? prev : null)
  }, [keySignature, followsKey])

  useEffect(() => {
    const selectedRef = itemRefs.current[selectedIndex]
    selectedRef?.scrollIntoView({ block: "nearest" })
  }, [selectedIndex])

  const { refs, floatingStyles } = useFloating({
    placement,
    middleware: [offset(4), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  })

  useEffect(() => {
    if (clientRect) {
      refs.setReference({
        getBoundingClientRect: () => clientRect() ?? new DOMRect(),
      })
    }
  }, [clientRect, refs])

  useImperativeHandle(ref, () => ({
    onKeyDown: (event: KeyboardEvent) => {
      if (items.length === 0) return false

      const selectedIndex = indexOfKey(selectedKeyRef.current)
      switch (event.key) {
        case "ArrowUp":
          event.preventDefault()
          arm(keys[selectedIndex < 0 ? items.length - 1 : (selectedIndex - 1 + items.length) % items.length])
          return true
        case "ArrowDown":
          event.preventDefault()
          arm(keys[selectedIndex < 0 ? 0 : (selectedIndex + 1) % items.length])
          return true
        case "Tab":
          event.preventDefault()
          command(items[Math.max(0, selectedIndex)])
          return true
        case "Enter":
          if (selectedIndex < 0) return false
          event.preventDefault()
          command(items[selectedIndex])
          return true
        case "Escape":
          return true
        default:
          return false
      }
    },
  }))

  if (!clientRect) return null

  const isEmpty = items.length === 0

  if (isEmpty && !emptyState) return null

  return (
    <div
      ref={refs.setFloating}
      style={floatingStyles}
      className={cn(
        "z-50 rounded-surface border bg-popover text-popover-foreground pointer-events-auto shadow-md",
        width
      )}
      role="listbox"
      aria-label={ariaLabel}
    >
      <div className="max-h-[min(280px,50dvh)] overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch]">
        <div className="p-1">
          {isEmpty ? (
            <div className="px-2.5 py-2 text-sm text-muted-foreground">{emptyState}</div>
          ) : (
            items.map((item, index) => (
              <button
                key={getKey(item)}
                ref={(el) => {
                  itemRefs.current[index] = el
                }}
                role="option"
                aria-selected={index === selectedIndex}
                className={cn(
                  "flex w-full items-start gap-2.5 rounded-control px-2.5 py-2 text-sm outline-hidden text-left",
                  "cursor-pointer transition-colors duration-100",
                  "hover:bg-muted",
                  index === selectedIndex && "bg-muted"
                )}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => command(item)}
                onMouseEnter={() => setSelectedKey(getKey(item))}
              >
                {renderItem(item)}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

export const SuggestionList = forwardRef(SuggestionListInner) as <T>(
  props: SuggestionListProps<T> & { ref?: React.ForwardedRef<SuggestionListRef> }
) => ReturnType<typeof SuggestionListInner>
