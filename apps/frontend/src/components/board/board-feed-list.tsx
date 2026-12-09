import { Virtualizer, type VirtualizerHandle } from "virtua"
import type { ReactNode, RefObject } from "react"

export interface BoardFeedListProps {
  scrollRef: RefObject<HTMLDivElement | null>
  listRef?: RefObject<VirtualizerHandle | null>
  startMargin: number
  keepMounted?: readonly number[]
  children: ReactNode
}

const BUFFER_SIZE_PX = 800

export function BoardFeedList({ scrollRef, listRef, startMargin, keepMounted, children }: BoardFeedListProps) {
  return (
    <Virtualizer
      ref={listRef}
      scrollRef={scrollRef}
      startMargin={startMargin}
      bufferSize={BUFFER_SIZE_PX}
      keepMounted={keepMounted}
    >
      {children}
    </Virtualizer>
  )
}
