import { Virtualizer, type VirtualizerHandle } from "virtua"
import type { ReactNode, RefObject } from "react"

export interface StreamContextListProps {
  scrollRef: RefObject<HTMLDivElement | null>
  listRef?: RefObject<VirtualizerHandle | null>
  children: ReactNode
}

const BUFFER_SIZE_PX = 600

export function StreamContextList({ scrollRef, listRef, children }: StreamContextListProps) {
  return (
    <Virtualizer ref={listRef} scrollRef={scrollRef} bufferSize={BUFFER_SIZE_PX}>
      {children}
    </Virtualizer>
  )
}
