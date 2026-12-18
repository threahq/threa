import { Virtualizer, type CustomItemComponentProps, type VirtualizerHandle } from "virtua"
import { createContext, useContext, useLayoutEffect, type ReactNode, type RefObject } from "react"

export interface BoardFeedListProps {
  scrollRef: RefObject<HTMLDivElement | null>
  listRef?: RefObject<VirtualizerHandle | null>
  startMargin: number
  keepMounted?: readonly number[]
  onRowShown?: () => void
  children: ReactNode
}

const BUFFER_SIZE_PX = 800

const RowShownContext = createContext<(() => void) | undefined>(undefined)

function BoardFeedRowSlot({ style, children, ref }: CustomItemComponentProps) {
  const onRowShown = useContext(RowShownContext)
  const shown = style.visibility !== "hidden"
  useLayoutEffect(() => {
    if (shown) onRowShown?.()
  }, [shown, onRowShown])
  return (
    <div ref={ref} style={style}>
      {children}
    </div>
  )
}

export function BoardFeedList({
  scrollRef,
  listRef,
  startMargin,
  keepMounted,
  onRowShown,
  children,
}: BoardFeedListProps) {
  return (
    <RowShownContext.Provider value={onRowShown}>
      <Virtualizer
        ref={listRef}
        scrollRef={scrollRef}
        item={BoardFeedRowSlot}
        startMargin={startMargin}
        bufferSize={BUFFER_SIZE_PX}
        keepMounted={keepMounted}
      >
        {children}
      </Virtualizer>
    </RowShownContext.Provider>
  )
}
