import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { toast } from "sonner"
import type { BoardView } from "@threahq/types"
import { useBoardViewService, usePreferencesOptional } from "@/contexts"
import { readCachedWorkspaceBootstrap, workspaceKeys } from "@/hooks/use-workspaces"
import type { SaveBoardViewInput, UpdateBoardViewInput } from "@/api"

export const boardViewKeys = {
  list: (workspaceId: string) => ["board-views", workspaceId] as const,
}

export function useBoardViews(workspaceId: string) {
  const boardViews = useBoardViewService()
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: boardViewKeys.list(workspaceId),
    queryFn: () => boardViews.list(workspaceId),
    initialData: () => readCachedWorkspaceBootstrap(queryClient, workspaceId, (bootstrap) => bootstrap.boardViews),
    initialDataUpdatedAt: () => queryClient.getQueryState(workspaceKeys.bootstrap(workspaceId))?.dataUpdatedAt,
    staleTime: 60_000,
    refetchOnReconnect: true,
  })
}

export interface BoardHome {
  view: BoardView | null
}

export function useBoardHome(workspaceId: string): BoardHome {
  const preferences = usePreferencesOptional()?.preferences ?? null
  const { data: views } = useBoardViews(workspaceId)
  const configuredId = preferences?.boardDefaultViewId ?? null
  const view = views?.find((v) => v.id === configuredId) ?? null
  return { view }
}

export function useSaveBoardView(workspaceId: string) {
  const boardViews = useBoardViewService()
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (input: SaveBoardViewInput) => boardViews.create(workspaceId, input),
    resultShownBy: "refetch: onSuccess invalidates the board views",
    onSuccess: () => queryClient.invalidateQueries({ queryKey: boardViewKeys.list(workspaceId) }),
    onError: () => toast.error("Couldn't save the view"),
  })
}

export function useUpdateBoardView(workspaceId: string) {
  const boardViews = useBoardViewService()
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateBoardViewInput }) =>
      boardViews.update(workspaceId, id, input),
    resultShownBy: "refetch: onSuccess invalidates the board views",
    onSuccess: () => queryClient.invalidateQueries({ queryKey: boardViewKeys.list(workspaceId) }),
    onError: () => toast.error("Couldn't update the view"),
  })
}

export function useDeleteBoardView(workspaceId: string) {
  const boardViews = useBoardViewService()
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (id: string) => boardViews.remove(workspaceId, id),
    resultShownBy: "refetch: onSuccess invalidates the board views",
    onSuccess: () => queryClient.invalidateQueries({ queryKey: boardViewKeys.list(workspaceId) }),
    onError: () => toast.error("Couldn't delete the view"),
  })
}
