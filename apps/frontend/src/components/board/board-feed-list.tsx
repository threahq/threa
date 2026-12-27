import { Virtualizer, type CustomItemComponentProps, type VirtualizerHandle } from "virtua"
import type { CardsOnScreen } from "@/hooks/use-board-arrivals"
import type { BoardLanding } from "@/hooks/use-stable-board-view"
import type { BoardPlaceCard } from "@/lib/board/place-storage"
import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react"

export interface FeedRowPlace {
  key: string
  place: string | null
}

export interface BoardFeedListProps {
  scrollRef: RefObject<HTMLDivElement | null>
  listRef: RefObject<VirtualizerHandle | null>
  rows: readonly FeedRowPlace[]
  held: ReadonlySet<string>
  ownTopKey: string | null
  landing: BoardLanding | null
  landingReady: boolean
  onLanded: () => void
  onRowShown?: () => void
  children: ReactNode
}

export const BUFFER_SIZE_PX = 800
const CARD_GAP_PX = 12
const LANDING_LIMIT_FRAMES = 120
const SCREENS_AHEAD = 2

const RowShownContext = createContext<(() => void) | undefined>(undefined)

function BoardFeedRowSlot({ style, index, children, ref }: CustomItemComponentProps) {
  const onRowShown = useContext(RowShownContext)
  const shown = style.visibility !== "hidden"
  useLayoutEffect(() => {
    if (shown) onRowShown?.()
  }, [shown, onRowShown])
  return (
    <div ref={ref} style={style} data-feed-row={index}>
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

export function readBoardPlace(
  list: VirtualizerHandle | null,
  scroller: HTMLElement | null,
  rows: readonly FeedRowPlace[],
  activityById: ReadonlyMap<string, number>
): BoardPlaceCard[] {
  if (!list || !scroller) return []
  const { ids } = readCardsOnScreen(list, scroller, rows)
  const cards = rows.flatMap(({ key }, index) =>
    ids.has(key)
      ? [{ id: key, placedMs: activityById.get(key) ?? 0, offsetPx: list.getItemOffset(index) - scroller.scrollTop }]
      : []
  )
  return [...cards.filter(({ offsetPx }) => offsetPx > -1), ...cards.filter(({ offsetPx }) => offsetPx <= -1)]
}

export function readActivityAhead(
  list: VirtualizerHandle | null,
  scroller: HTMLElement | null,
  rows: readonly FeedRowPlace[],
  activityById: ReadonlyMap<string, number>
): number {
  if (!list || !scroller || rows.length === 0) return Infinity
  const ahead = scroller.scrollTop + (1 + SCREENS_AHEAD) * scroller.clientHeight
  if (ahead >= list.scrollSize) return -Infinity
  return (
    rows
      .slice(list.findItemIndex(ahead))
      .reduce<number | undefined>((ms, { key }) => ms ?? activityById.get(key), undefined) ?? -Infinity
  )
}

function landOn(list: VirtualizerHandle, scroller: HTMLElement, index: number, offsetPx: number): boolean {
  const wanted = Math.max(0, list.getItemOffset(index) - offsetPx)
  if (Math.abs(scroller.scrollTop - wanted) > 0.5) {
    scroller.scrollTop = wanted
    return false
  }
  const screen = scroller.getBoundingClientRect()
  const slots = [...scroller.querySelectorAll<HTMLElement>("[data-feed-row]")].map((slot) => ({
    index: Number(slot.dataset.feedRow),
    measured: slot.style.visibility !== "hidden",
    box: slot.getBoundingClientRect(),
  }))
  const target = slots.find((slot) => slot.index === index)
  return (
    target !== undefined &&
    Math.abs(target.box.top - screen.top - (list.getItemOffset(index) - wanted)) <= 1 &&
    slots.every(({ measured, box }) => measured || box.bottom <= screen.top || box.top >= screen.bottom)
  )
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
  rows,
  held,
  ownTopKey,
  landing,
  landingReady,
  onLanded,
  onRowShown,
  children,
}: BoardFeedListProps) {
  const shownRef = useRef({ rows, landing })
  const roomRef = useRef<HTMLDivElement>(null)
  const itemKeys = useMemo(() => rows.map((row) => row.key), [rows, landing])
  const { anchorKey, room } = useMemo(() => {
    const list = listRef.current
    const scroller = scrollRef.current
    const shown = shownRef.current
    if (landing) return { anchorKey: undefined, room: "100vh" }
    const landed = shown.landing !== null
    const ownPostOnTop =
      ownTopKey !== null &&
      scroller !== null &&
      scroller.scrollTop < 1 &&
      !shown.rows.some(({ key }) => key === ownTopKey)
    const unchanged = shown.rows === rows && !landed
    if (!list || !scroller || unchanged || ownPostOnTop) return { anchorKey: undefined, room: 0 }
    return {
      anchorKey: pickAnchor(list, scroller, shown.rows, rows, held),
      room: roomBelow(roomRef.current, scroller),
    }
  }, [rows, landing])
  useLayoutEffect(() => {
    shownRef.current = { rows, landing }
  }, [rows, landing])
  const landingFramesRef = useRef(0)
  useLayoutEffect(() => {
    landingFramesRef.current = 0
  }, [landing])
  useLayoutEffect(() => {
    if (!landing) return
    let frame = 0
    const step = () => {
      const list = listRef.current
      const scroller = scrollRef.current
      if (list && scroller && scroller.clientHeight > 0) {
        const index = rows.findIndex(({ key }) => key === landing.id)
        const there = index < 0 || (landOn(list, scroller, index, landing.offsetPx) && landingReady)
        landingFramesRef.current += 1
        if (there || landingFramesRef.current > LANDING_LIMIT_FRAMES) {
          onLanded()
          return
        }
      }
      frame = requestAnimationFrame(step)
    }
    step()
    return () => cancelAnimationFrame(frame)
  }, [landing, landingReady, rows, listRef, scrollRef, onLanded])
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
