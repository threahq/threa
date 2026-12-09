import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import {
  archiveMemo,
  deleteMemo,
  getMemo,
  searchMemos,
  unarchiveMemo,
  updateMemo,
  type MemoDetailResponse,
  type MemoSearchRequest,
  type MemoSearchResponse,
  type MemoUpdateRequest,
} from "@/api"

export const memoKeys = {
  all: ["memos"] as const,
  searches: (workspaceId: string) => [...memoKeys.all, "search", workspaceId] as const,
  search: (workspaceId: string, request: MemoSearchRequest) => [...memoKeys.searches(workspaceId), request] as const,
  detail: (workspaceId: string, memoId: string) => [...memoKeys.all, "detail", workspaceId, memoId] as const,
}

export function useMemoSearch(workspaceId: string, request: MemoSearchRequest, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: memoKeys.search(workspaceId, request),
    queryFn: () => searchMemos(workspaceId, request),
    enabled: !!workspaceId && (options?.enabled ?? true),
    placeholderData: keepPreviousData,
  })
}

export function useMemoDetail(workspaceId: string, memoId: string | null) {
  return useQuery({
    queryKey: memoKeys.detail(workspaceId, memoId ?? ""),
    queryFn: () => getMemo(workspaceId, memoId!),
    enabled: !!workspaceId && !!memoId,
  })
}

function useMemoMutationSettled(workspaceId: string) {
  const queryClient = useQueryClient()
  return (response: MemoDetailResponse) => {
    queryClient.setQueryData(memoKeys.detail(workspaceId, response.memo.memo.id), response)
    void queryClient.invalidateQueries({ queryKey: memoKeys.searches(workspaceId) })
  }
}

export function useUpdateMemo(workspaceId: string) {
  const showResult = useMemoMutationSettled(workspaceId)
  return useActionMutation({
    mutationFn: ({ memoId, update }: { memoId: string; update: MemoUpdateRequest }) =>
      updateMemo(workspaceId, memoId, update),
    showResult,
  })
}

export function useArchiveMemo(workspaceId: string) {
  const showResult = useMemoMutationSettled(workspaceId)
  return useActionMutation({
    mutationFn: (memoId: string) => archiveMemo(workspaceId, memoId),
    showResult,
  })
}

export function useUnarchiveMemo(workspaceId: string) {
  const showResult = useMemoMutationSettled(workspaceId)
  return useActionMutation({
    mutationFn: (memoId: string) => unarchiveMemo(workspaceId, memoId),
    showResult,
  })
}

export function useDeleteMemo(workspaceId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (memoId: string) => deleteMemo(workspaceId, memoId),
    showResult: (_result, memoId) => {
      queryClient.removeQueries({ queryKey: memoKeys.detail(workspaceId, memoId) })
      queryClient.setQueriesData<MemoSearchResponse>({ queryKey: memoKeys.searches(workspaceId) }, (old) =>
        old ? { ...old, results: old.results.filter((r) => r.memo.id !== memoId) } : old
      )
      void queryClient.invalidateQueries({ queryKey: memoKeys.searches(workspaceId) })
    },
  })
}
