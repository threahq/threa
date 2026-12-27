import { useEffect, useRef, type RefObject } from "react"
import type { useWorkspaceConversations } from "./use-conversations"

const MAX_PAGES_UNTOUCHED = 20
const USE_EVENTS = ["scroll", "wheel", "touchstart", "keydown"] as const

interface BoardPagingOptions {
  pages: Pick<
    ReturnType<typeof useWorkspaceConversations>,
    "data" | "hasNextPage" | "isFetching" | "isFetchNextPageError" | "fetchNextPage"
  >
  cachedIds: ReadonlySet<string>
  view: string
  placeMs: number
  scrollerRef: RefObject<HTMLElement | null>
  readAheadMs: () => number
}

export function useBoardPaging({
  pages: { data, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage },
  cachedIds,
  view,
  placeMs,
  scrollerRef,
  readAheadMs,
}: BoardPagingOptions): void {
  const fetchedRef = useRef({ view, pages: 0 })
  const lastPage = data?.pages.at(-1)?.posts ?? []
  const inCache = lastPage.length === 0 || lastPage.some((post) => cachedIds.has(post.conversation.id))
  useEffect(() => {
    if (fetchedRef.current.view !== view) fetchedRef.current = { view, pages: 0 }
    const oldest = data?.pages.flatMap((page) => page.posts).at(-1)
    if (!oldest || !inCache || !hasNextPage || isFetching || isFetchNextPageError) return
    const oldestMs = Date.parse(oldest.conversation.lastActivityAt)
    const fill = () => {
      if (fetchedRef.current.pages >= MAX_PAGES_UNTOUCHED || oldestMs <= Math.min(placeMs, readAheadMs())) return
      fetchedRef.current.pages += 1
      void fetchNextPage({ cancelRefetch: false })
    }
    const onUse = () => {
      fetchedRef.current.pages = 0
      fill()
    }
    fill()
    const scroller = scrollerRef.current
    for (const event of USE_EVENTS) scroller?.addEventListener(event, onUse, { passive: true })
    return () => {
      for (const event of USE_EVENTS) scroller?.removeEventListener(event, onUse)
    }
  }, [
    data,
    inCache,
    hasNextPage,
    isFetching,
    isFetchNextPageError,
    fetchNextPage,
    view,
    placeMs,
    scrollerRef,
    readAheadMs,
  ])
}
