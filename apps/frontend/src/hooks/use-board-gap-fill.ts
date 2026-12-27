import { useEffect, useRef } from "react"
import type { useWorkspaceConversations } from "./use-conversations"

const MAX_PAGES = 20

type BoardPages = Pick<
  ReturnType<typeof useWorkspaceConversations>,
  "data" | "hasNextPage" | "isFetching" | "isFetchNextPageError" | "fetchNextPage"
>

export function useBoardGapFill(
  { data, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage }: BoardPages,
  viewKey: string,
  reachMs: number | null
): void {
  const filledRef = useRef({ viewKey, pages: 0 })
  useEffect(() => {
    if (filledRef.current.viewKey !== viewKey) filledRef.current = { viewKey, pages: 0 }
    if (reachMs === null || !data || !hasNextPage || isFetching || isFetchNextPageError) return
    if (filledRef.current.pages >= MAX_PAGES) return
    const oldest = data.pages.flatMap((page) => page.posts).at(-1)
    if (!oldest || Date.parse(oldest.conversation.lastActivityAt) <= reachMs) return
    filledRef.current.pages += 1
    void fetchNextPage()
  }, [data, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage, viewKey, reachMs])
}
