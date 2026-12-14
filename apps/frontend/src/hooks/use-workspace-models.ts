import { useQuery } from "@tanstack/react-query"
import { modelsApi } from "@/api"

export const workspaceModelKeys = {
  list: (workspaceId: string) => ["workspace-models", workspaceId] as const,
}

export function useWorkspaceModels(workspaceId: string) {
  return useQuery({
    queryKey: workspaceModelKeys.list(workspaceId),
    queryFn: () => modelsApi.list(workspaceId),
    enabled: !!workspaceId,
  })
}
