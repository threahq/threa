import { type CSSProperties, type ReactElement, type ReactNode, useRef } from "react"
import { Virtualizer, type CustomItemComponentProps, type VirtualizerHandle } from "virtua"
import { cn } from "@/lib/utils"

function TimelineRowSlot({ style, children, ref }: CustomItemComponentProps) {
  return (
    <div ref={ref} style={{ ...style, contain: "none", isolation: "isolate" }}>
      {children}
    </div>
  )
}

interface VirtualizedScrollerItem {
  key: string
  node: ReactNode
}

interface VirtualizedScrollerProps {
  scrollKey: string
  items: readonly VirtualizedScrollerItem[]
  registerScroller: (node: HTMLDivElement | null) => void
  scrollerRef: React.RefObject<HTMLDivElement | null>
  listRef: React.RefObject<VirtualizerHandle | null>
  contentRef: React.RefObject<HTMLDivElement | null>
  shift: boolean
  isInitialSettling: boolean
  onScroll: () => void
  startMargin?: { heightPx: number; content?: ReactNode }
  className?: string
  style?: CSSProperties
  scrollerProps?: React.HTMLAttributes<HTMLElement>
  "data-stream-scroller"?: string
  itemClassName?: string
  hasRenderedContent: boolean
  footer?: ReactNode
  overlay?: ReactNode
  mask?: ReactNode
  skeleton?: ReactNode
}

export function useRenderedContentLatch(itemCount: number): boolean {
  const latched = useRef(false)
  if (itemCount > 0) latched.current = true
  return latched.current
}

export function VirtualizedScroller({
  scrollKey,
  items,
  registerScroller,
  scrollerRef,
  listRef,
  contentRef,
  shift,
  isInitialSettling,
  onScroll,
  startMargin,
  className,
  style,
  scrollerProps,
  itemClassName,
  hasRenderedContent,
  footer,
  overlay,
  mask,
  skeleton,
  ...dataAttributes
}: VirtualizedScrollerProps) {
  const wrappers = useRef(new WeakMap<object, { key: string; className?: string; element: ReactElement }>())
  if (items.length === 0) {
    return hasRenderedContent ? <div className="h-full" aria-hidden /> : <>{skeleton}</>
  }

  return (
    <>
      <div
        {...scrollerProps}
        key={scrollKey}
        ref={registerScroller}
        className={cn(
          "h-full [scrollbar-gutter:stable] overflow-y-auto overflow-x-hidden overscroll-y-contain",
          className
        )}
        style={{ overflowAnchor: "none", ...style }}
        onScroll={onScroll}
        data-suppress-pull-refresh="true"
        {...dataAttributes}
      >
        <div ref={contentRef}>
          {startMargin != null && (
            <div
              aria-hidden={startMargin.content == null}
              className="flex flex-col justify-end overflow-hidden"
              style={{ height: startMargin.heightPx }}
            >
              {startMargin.content}
            </div>
          )}
          <div data-timeline-rows>
            <Virtualizer
              ref={listRef}
              scrollRef={scrollerRef}
              item={TimelineRowSlot}
              startMargin={startMargin?.heightPx}
              shift={shift}
              bufferSize={2000}
            >
              {items.map(({ key, node }) => {
                const cached = typeof node === "object" && node !== null ? wrappers.current.get(node) : undefined
                if (cached?.key === key && cached.className === itemClassName) return cached.element
                const element = (
                  <div key={key} className={itemClassName}>
                    {node}
                  </div>
                )
                if (typeof node === "object" && node !== null) {
                  wrappers.current.set(node, { key, className: itemClassName, element })
                }
                return element
              })}
            </Virtualizer>
          </div>
          {footer}
        </div>
      </div>
      {overlay}
      {isInitialSettling && (
        <div
          aria-hidden
          data-testid="settle-mask"
          className={cn(
            "pointer-events-none absolute inset-0 z-10 overflow-hidden bg-background",
            mask && "[scrollbar-gutter:stable]"
          )}
        >
          {mask ?? skeleton}
        </div>
      )}
    </>
  )
}
