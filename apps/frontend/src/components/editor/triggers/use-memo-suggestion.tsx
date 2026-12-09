import { useCallback } from "react"
import { useParams } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import type { Memo } from "@threahq/types"
import { searchMemos } from "@/api"
import { memoKeys } from "@/hooks/use-memos"
import { MemoSuggestionList } from "./memo-suggestion-list"
import { useSuggestion } from "./use-suggestion"

const MEMO_SEARCH_LIMIT = 8

export function useMemoSuggestion(anchorStreamId?: string) {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const queryClient = useQueryClient()

  const searchItems = useCallback(
    async (query: string): Promise<Memo[]> => {
      if (!workspaceId) return []
      const trimmed = query.trim()
      const request = { query: trimmed, limit: MEMO_SEARCH_LIMIT, anchorStreamId }
      const response = await queryClient.fetchQuery({
        queryKey: memoKeys.search(workspaceId, request),
        queryFn: () => searchMemos(workspaceId, request),
        staleTime: 30_000,
      })
      return response.results.map((result) => result.memo)
    },
    [workspaceId, queryClient, anchorStreamId]
  )

  const renderList = useCallback(
    (props: {
      ref: React.RefObject<{ onKeyDown: (event: KeyboardEvent) => boolean } | null>
      items: Memo[]
      query: string
      clientRect: (() => DOMRect | null) | null
      command: (item: Memo) => void
    }) => (
      <MemoSuggestionList
        ref={props.ref}
        items={props.items}
        clientRect={props.clientRect}
        command={props.command}
        emptyState="No memos found"
      />
    ),
    []
  )

  const { suggestionConfig, renderSuggestionList, isActive } = useSuggestion<Memo>({
    extensionName: "memoSearch",
    searchItems,
    renderList,
    rendersEmptyState: true,
  })

  return {
    suggestionConfig,
    renderMemoList: renderSuggestionList,
    isActive,
  }
}
