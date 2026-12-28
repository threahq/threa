import { useLayoutEffect, useState, type RefObject } from "react"
import type { VirtualizerHandle } from "virtua"
import { UnreadJumpControl } from "@/components/timeline/jump-controls"
import { readUnseenCards, type FeedRowPlace } from "./board-feed-list"

interface BoardNewAboveProps {
  unseen: ReadonlySet<string>
  dismissed: boolean
  rows: readonly FeedRowPlace[]
  listRef: RefObject<VirtualizerHandle | null>
  scrollerRef: RefObject<HTMLElement | null>
  onSeen: (ids: string[]) => void
  onJump: () => void
  onDismiss: () => void
}

export function BoardNewAbove({
  unseen,
  dismissed,
  rows,
  listRef,
  scrollerRef,
  onSeen,
  onJump,
  onDismiss,
}: BoardNewAboveProps) {
  const [count, setCount] = useState(0)
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const read = () => readUnseenCards(listRef.current, scroller, rows, unseen)
    setCount(read().above)
    if (unseen.size === 0) return
    const onScroll = () => {
      const { shown, above } = read()
      setCount(above)
      if (shown.length > 0) onSeen(shown)
    }
    scroller.addEventListener("scroll", onScroll, { passive: true })
    return () => scroller.removeEventListener("scroll", onScroll)
  }, [unseen, rows, listRef, scrollerRef, onSeen])

  const visible = count > 0 && !dismissed
  return (
    <>
      <span className="sr-only" role="status">
        {visible ? `${count} ${count === 1 ? "update" : "updates"} above` : ""}
      </span>
      {visible && (
        <UnreadJumpControl
          unreadCount={count}
          word="new"
          onJump={onJump}
          onDismiss={onDismiss}
          dismissLabel="Dismiss new marker"
        />
      )}
    </>
  )
}
