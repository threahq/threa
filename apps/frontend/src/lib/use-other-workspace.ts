import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { ConnectedWorkspace, WorkspaceBootstrap } from "@threahq/types"
import { workspaceKeys } from "@/hooks/use-workspaces"

/** A workspace this one shares or has shared a channel with, from the workspace bootstrap; null when unknown. */
export function useOtherWorkspace(
  workspaceId: string,
  otherWorkspaceId: string | null | undefined
): ConnectedWorkspace | null {
  const queryClient = useQueryClient()
  const { data } = useQuery({
    queryKey: workspaceKeys.bootstrap(workspaceId),
    queryFn: () => queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId)) ?? null,
    enabled: false,
    staleTime: Infinity,
    select: (bootstrap) => bootstrap?.otherWorkspaces?.find((workspace) => workspace.id === otherWorkspaceId) ?? null,
  })
  return data ?? null
}
