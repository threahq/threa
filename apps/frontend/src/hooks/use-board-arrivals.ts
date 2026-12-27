import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react"
import { hasOpenRevealWindow } from "./board-reveal-windows"
import { useBoardMessageAuthors } from "./use-board-card-messages"
import type { BoardArrival, StableBoardView } from "./use-stable-board-view"

const SCROLL_IDLE_MS = 150
const READY_LIMIT_MS = 5000

export interface CardsOnScreen {
  ids: ReadonlySet<string>
  first: string | null
}

interface BoardArrivalsOptions {
  workspaceId: string
  viewerId: string | null
  view: Pick<StableBoardView, "arrivals" | "settle" | "place">
  ready: ReadonlySet<string>
  held: ReadonlySet<string>
  active: boolean
  scrollerRef: RefObject<HTMLElement | null>
  readCardsOnScreen: () => CardsOnScreen
}

const arrivalId = (arrival: BoardArrival) => arrival.post.conversation.id

function newestMessageId({ post }: BoardArrival): string {
  return (post.conversation.messageIds ?? []).reduce((newest, id) => (id > newest ? id : newest), "")
}

function byViewer(arrival: BoardArrival): BoardArrival {
  const startedNow = newestMessageId(arrival) === arrival.post.openingMessage?.id
  return { ...arrival, kind: startedNow ? "own" : "gap" }
}

function useScrollIdle(scrollerRef: RefObject<HTMLElement | null>): () => boolean {
  const scrolledAtRef = useRef(-Infinity)
  const touchesRef = useRef(0)
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const onScroll = () => {
      scrolledAtRef.current = performance.now()
    }
    const onTouchStart = (event: TouchEvent) => {
      touchesRef.current = event.touches.length
      const target = event.target
      const onTouchEnd = (end: Event) => {
        touchesRef.current = (end as TouchEvent).touches.length
        target?.removeEventListener("touchend", onTouchEnd)
        target?.removeEventListener("touchcancel", onTouchEnd)
      }
      target?.addEventListener("touchend", onTouchEnd)
      target?.addEventListener("touchcancel", onTouchEnd)
    }
    scroller.addEventListener("scroll", onScroll, { passive: true })
    scroller.addEventListener("touchstart", onTouchStart, { passive: true })
    return () => {
      scroller.removeEventListener("scroll", onScroll)
      scroller.removeEventListener("touchstart", onTouchStart)
    }
  }, [scrollerRef])
  return () => touchesRef.current === 0 && performance.now() - scrolledAtRef.current >= SCROLL_IDLE_MS
}

export function useBoardArrivals({
  workspaceId,
  viewerId,
  view: { arrivals, settle, place },
  ready,
  held,
  active,
  scrollerRef,
  readCardsOnScreen,
}: BoardArrivalsOptions): void {
  const newestMessages = useMemo(
    () =>
      arrivals
        .filter((arrival) => arrival.kind !== "gap")
        .map((arrival) => ({
          messageId: newestMessageId(arrival),
          streamIds: [arrival.post.conversation.streamId, ...(arrival.post.streamIds ?? [])],
        })),
    [arrivals]
  )
  const authors = useBoardMessageAuthors(workspaceId, newestMessages)
  const scrollIsIdle = useScrollIdle(scrollerRef)
  const waitingSinceRef = useRef<ReadonlyMap<string, number>>(new Map())

  useLayoutEffect(() => {
    if (!active) return
    const waitingSince = new Map(
      arrivals.map((arrival) => {
        const id = arrivalId(arrival)
        return [id, waitingSinceRef.current.get(id) ?? performance.now()]
      })
    )
    waitingSinceRef.current = waitingSince
    let timer: ReturnType<typeof setTimeout> | undefined
    const admit = () => {
      const onScreen = readCardsOnScreen()
      const inUse = (id: string) => onScreen.ids.has(id) || held.has(id)
      const now = performance.now()
      const staying: BoardArrival[] = []
      const due: BoardArrival[] = []
      let nextTry = Infinity
      for (const arrival of arrivals) {
        const id = arrivalId(arrival)
        const author = authors.get(newestMessageId(arrival))
        const limit = (waitingSince.get(id) ?? now) + READY_LIMIT_MS
        const own = author !== undefined && author === viewerId
        const settled = ready.has(id) && (arrival.kind === "gap" || author !== undefined)
        if (arrival.kind === "moved" && (inUse(id) || own)) staying.push(arrival)
        else if (settled || now >= limit) due.push(own ? byViewer(arrival) : arrival)
        else nextTry = Math.min(nextTry, limit)
      }
      if (staying.length > 0) {
        settle(staying)
        return
      }
      if (due.length > 0) {
        if (scrollIsIdle() && !hasOpenRevealWindow(scrollerRef)) {
          place(due, onScreen.first, inUse)
          return
        }
        nextTry = now + SCROLL_IDLE_MS
      }
      if (nextTry < Infinity) timer = setTimeout(admit, nextTry - now)
    }
    if (arrivals.length > 0) admit()
    return () => clearTimeout(timer)
  }, [active, arrivals, ready, held, authors, viewerId, settle, place, readCardsOnScreen, scrollerRef])
}
