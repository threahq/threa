import { Virtualizer, type CustomItemComponentProps, type VirtualizerHandle } from "virtua"
import type { CardsOnScreen } from "@/hooks/use-board-arrivals"
import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react"

export interface FeedRowPlace {
  key: string
  place: string | null
}

export interface BoardFeedListProps {
  scrollRef: RefObject<HTMLDivElement | null>
  listRef: RefObject<VirtualizerHandle | null>
  viewKey: string
  rows: readonly FeedRowPlace[]
  held: ReadonlySet<string>
  ownTopKey: string | null
  onRowShown?: () => void
  children: ReactNode
}

export const BUFFER_SIZE_PX = 800
const CARD_GAP_PX = 12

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

export function readCardsOnScreen(
  list: VirtualizerHandle | null,
  scroller: HTMLElement | null,
  rows: readonly FeedRowPlace[]
): CardsOnScreen {
  const ids = new Set<string>()
  let first: string | null = null
  if (!list || !scroller || rows.length === 0) return { ids, first }
  const top = scroller.scrollTop
  const bottom = top + scroller.clientHeight
  for (let index = list.findItemIndex(top); index < rows.length; index++) {
    const offset = list.getItemOffset(index)
    if (rows[index].place === null || offset + list.getItemSize(index) - CARD_GAP_PX <= top + 1) continue
    first ??= rows[index].key
    if (offset >= bottom - 1) break
    ids.add(rows[index].key)
  }
  return { ids, first }
}

export function readUnseenCards(
  list: VirtualizerHandle | null,
  scroller: HTMLElement,
  rows: readonly FeedRowPlace[],
  unseen: ReadonlySet<string>
): { shown: string[]; above: number } {
  const shown: string[] = []
  let above = 0
  if (!list) return { shown, above }
  const top = scroller.scrollTop
  const bottom = top + scroller.clientHeight
  rows.forEach((row, index) => {
    if (!unseen.has(row.key)) return
    const start = list.getItemOffset(index)
    const end = start + list.getItemSize(index) - CARD_GAP_PX
    const visible = Math.min(end, bottom) - Math.max(start, top)
    if ((start >= top - 1 && start < bottom - 1) || visible >= scroller.clientHeight / 2) shown.push(row.key)
    else if (start < top) above += 1
  })
  return { shown, above }
}

function pickAnchor(
  list: VirtualizerHandle,
  scroller: HTMLElement,
  shown: readonly FeedRowPlace[],
  next: readonly FeedRowPlace[],
  held: ReadonlySet<string>
): string | undefined {
  const kept = new Set(next.flatMap((row) => (row.place === null ? [] : [row.place])))
  const keeps = (row: FeedRowPlace) => row.place !== null && kept.has(row.place)
  const top = scroller.scrollTop
  const bottom = top + scroller.clientHeight
  const first = list.findItemIndex(top)
  const whole = list.getItemOffset(first) < top - 0.5 ? first + 1 : first
  let below = whole
  while (below < shown.length && list.getItemOffset(below) < bottom) below++
  const visible = shown.slice(whole, below)
  const anchor =
    visible.find((row) => held.has(row.key) && keeps(row)) ??
    visible.find(keeps) ??
    [...shown.slice(first, whole), ...shown.slice(below), ...shown.slice(0, first).reverse()].find(keeps)
  return anchor?.key
}

function roomBelow(room: HTMLElement | null, scroller: HTMLElement): number {
  const content = room?.parentElement
  if (!content) return 0
  const blank = scroller.getBoundingClientRect().bottom - content.getBoundingClientRect().bottom
  return Math.max(0, room.offsetHeight + blank)
}

export function BoardFeedList({
  scrollRef,
  listRef,
  viewKey,
  rows,
  held,
  ownTopKey,
  onRowShown,
  children,
}: BoardFeedListProps) {
  const shownRef = useRef({ rows, viewKey })
  const roomRef = useRef<HTMLDivElement>(null)
  const itemKeys = useMemo(() => rows.map((row) => row.key), [rows])
  const { anchorKey, room } = useMemo(() => {
    const list = listRef.current
    const scroller = scrollRef.current
    const shown = shownRef.current
    const ownPostOnTop =
      ownTopKey !== null &&
      scroller !== null &&
      scroller.scrollTop < 1 &&
      !shown.rows.some(({ key }) => key === ownTopKey)
    if (!list || !scroller || shown.rows === rows || shown.viewKey !== viewKey || ownPostOnTop)
      return { anchorKey: undefined, room: 0 }
    return {
      anchorKey: pickAnchor(list, scroller, shown.rows, rows, held),
      room: roomBelow(roomRef.current, scroller),
    }
  }, [rows, viewKey])
  useLayoutEffect(() => {
    shownRef.current = { rows, viewKey }
  }, [rows, viewKey])
  const keepMounted = useMemo(() => rows.flatMap((row, index) => (held.has(row.key) ? [index] : [])), [rows, held])
  return (
    <RowShownContext.Provider value={onRowShown}>
      <Virtualizer
        ref={listRef}
        scrollRef={scrollRef}
        item={BoardFeedRowSlot}
        bufferSize={BUFFER_SIZE_PX}
        keepMounted={keepMounted}
        itemKeys={itemKeys}
        anchorKey={anchorKey}
      >
        {children}
      </Virtualizer>
      <div ref={roomRef} style={{ height: room }} aria-hidden />
    </RowShownContext.Provider>
  )
}
