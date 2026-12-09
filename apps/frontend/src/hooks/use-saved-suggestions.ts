import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { useSavedSuggestionsService } from "@/contexts"
import { persistSavedRows, savedKeys } from "./use-saved"
import type { SavedSuggestionStatus } from "@threahq/types"

export const savedSuggestionKeys = {
  all: ["saved-suggestions"] as const,
  list: (workspaceId: string, status: SavedSuggestionStatus) => ["saved-suggestions", workspaceId, status] as const,
}

export function useSuggestedList(workspaceId: string) {
  const service = useSavedSuggestionsService()
  const query = useQuery({
    queryKey: savedSuggestionKeys.list(workspaceId, "suggested"),
    queryFn: () => service.list(workspaceId, { status: "suggested", limit: 50 }),
    staleTime: Infinity,
    refetchOnMount: true,
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
    enabled: !!workspaceId,
  })
  return {
    items: query.data?.suggestions ?? [],
    isLoading: query.isLoading,
    nextCursor: query.data?.nextCursor ?? null,
  }
}

export function useSuggestedCount(workspaceId: string): number {
  const { items } = useSuggestedList(workspaceId)
  return items.length
}

export function useAcceptSuggestion(workspaceId: string) {
  const service = useSavedSuggestionsService()
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (suggestionId: string) => service.accept(workspaceId, suggestionId),
    showResult: (res) => {
      void persistSavedRows(workspaceId, [res.saved])
      queryClient.invalidateQueries({ queryKey: savedSuggestionKeys.list(workspaceId, "suggested") })
      queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "saved") })
    },
  })
}

export function useDismissSuggestion(workspaceId: string) {
  const service = useSavedSuggestionsService()
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (suggestionId: string) => service.dismiss(workspaceId, suggestionId),
    resultShownBy: "refetch: onSuccess invalidates the suggested list",
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: savedSuggestionKeys.list(workspaceId, "suggested") })
    },
  })
}
