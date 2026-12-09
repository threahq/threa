import { useInfiniteQuery } from "@tanstack/react-query"
import { streamContextApi, type ListStreamContextRequest } from "@/api"
import { contextGroupRef, seedStreamContextItems } from "@/stores/stream-context-store"
import type { ContextCategory, ListStreamContextResponse, StreamContextScope } from "@threahq/types"

export const streamContextKeys = {
  all: ["stream-context"] as const,
  feed: (workspaceId: string, streamId: string, params: Record<string, string | undefined>) =>
    ["stream-context", workspaceId, streamId, params] as const,
}

interface FeedPageParam {
  cursor: string
  atOrOlderThan: string | null
  seenDocGroupRefs: string[]
}

function listsEveryDoc(request: ListStreamContextRequest, page: ListStreamContextResponse): boolean {
  const includesDocs =
    (request.category === undefined || request.category === "doc") &&
    (request.categories === undefined || request.categories.includes("doc"))
  return page.mode === "index" && includesDocs && !request.q && !request.from && !request.before && !request.after
}

const oldestHead = (page: ListStreamContextResponse) => page.items.at(-1)?.occurredAt ?? null

export interface UseStreamContextFeedOptions {
  scope?: StreamContextScope
  category?: ContextCategory
  categories?: ContextCategory[]
  q?: string
  from?: string
  before?: string
  after?: string
  enabled?: boolean
}

export interface StreamContextFeed {
  counts: ListStreamContextResponse["counts"]
  mode: ListStreamContextResponse["mode"] | null
  hasNextPage: boolean
  fetchNextPage: () => Promise<{ hasNextPage: boolean }>
  isFetchingNextPage: boolean
  isLoading: boolean
  isError: boolean
}

export function useStreamContextFeed(
  workspaceId: string,
  streamId: string,
  rootStreamId: string,
  options: UseStreamContextFeedOptions = {}
): StreamContextFeed {
  const { scope = "tree", category, categories, q, from, before, after, enabled = true } = options
  const categoriesKey = categories?.join(",")

  const query = useInfiniteQuery({
    queryKey: streamContextKeys.feed(workspaceId, streamId, {
      scope,
      category,
      categories: categoriesKey,
      q,
      from,
      before,
      after,
    }),
    queryFn: async ({ pageParam }) => {
      const request: ListStreamContextRequest = {
        scope,
        category,
        categories,
        q,
        from,
        before,
        after,
        cursor: pageParam?.cursor,
      }
      const requestedAt = Date.now()
      const page = await streamContextApi.list(workspaceId, streamId, request)
      const docWindow = listsEveryDoc(request, page)
        ? {
            streamId,
            scope,
            newerThan: page.nextCursor ? oldestHead(page) : null,
            atOrOlderThan: pageParam?.atOrOlderThan ?? null,
            seenDocGroupRefs: pageParam?.seenDocGroupRefs ?? [],
            requestedAt,
          }
        : undefined
      await seedStreamContextItems(workspaceId, rootStreamId, page.items, docWindow)
      return page
    },
    initialPageParam: undefined as FeedPageParam | undefined,
    getNextPageParam: (lastPage, allPages): FeedPageParam | undefined =>
      lastPage.nextCursor
        ? {
            cursor: lastPage.nextCursor,
            atOrOlderThan: oldestHead(lastPage),
            seenDocGroupRefs: allPages.flatMap((page) =>
              page.items.filter((item) => item.category === "doc").map(contextGroupRef)
            ),
          }
        : undefined,
    staleTime: Infinity,
    refetchOnMount: true,
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
    enabled: enabled && !!workspaceId && !!streamId,
  })

  const firstPage = query.data?.pages[0]
  return {
    counts: firstPage?.counts ?? null,
    mode: firstPage?.mode ?? null,
    hasNextPage: query.hasNextPage,
    fetchNextPage: async () => ({ hasNextPage: (await query.fetchNextPage()).hasNextPage }),
    isFetchingNextPage: query.isFetchingNextPage,
    isLoading: query.isLoading,
    isError: query.isError,
  }
}
