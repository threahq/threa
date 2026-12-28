import { useCallback, useEffect, useRef, useState, type RefObject } from "react"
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
}: BoardPagingOptions): { stopped: boolean; resume: () => void } {
  const fetchedRef = useRef({ view, pages: 0 })
  const [stoppedView, setStoppedView] = useState<string | null>(null)
  const lastPage = data?.pages.at(-1)?.posts ?? []
  const inCache = lastPage.length === 0 || lastPage.some((post) => cachedIds.has(post.conversation.id))
  useEffect(() => {
    if (fetchedRef.current.view !== view) {
      fetchedRef.current = { view, pages: 0 }
      setStoppedView(null)
    }
    const oldest = data?.pages.flatMap((page) => page.posts).at(-1)
    if (!oldest || !inCache || !hasNextPage || isFetching || isFetchNextPageError) return
    const oldestMs = Date.parse(oldest.conversation.lastActivityAt)
    const fill = () => {
      if (oldestMs <= Math.min(placeMs, readAheadMs())) return
      if (fetchedRef.current.pages >= MAX_PAGES_UNTOUCHED) {
        setStoppedView(view)
        return
      }
      fetchedRef.current.pages += 1
      void fetchNextPage({ cancelRefetch: false })
    }
    const onUse = () => {
      fetchedRef.current.pages = 0
      setStoppedView(null)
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
  const resume = useCallback(() => {
    fetchedRef.current.pages = 0
    setStoppedView(null)
    void fetchNextPage({ cancelRefetch: false })
  }, [fetchNextPage])
  return { stopped: stoppedView === view, resume }
}
