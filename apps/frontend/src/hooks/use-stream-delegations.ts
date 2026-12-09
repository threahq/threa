import { useQuery } from "@tanstack/react-query"
import { delegationsApi } from "@/api"

export const delegationKeys = {
  all: ["delegations"] as const,
  stream: (workspaceId: string, streamId: string) => [...delegationKeys.all, "stream", workspaceId, streamId] as const,
}

export function useStreamDelegations(workspaceId: string, streamId: string) {
  return useQuery({
    queryKey: delegationKeys.stream(workspaceId, streamId),
    queryFn: () => delegationsApi.list(workspaceId, streamId),
    enabled: !!workspaceId && !!streamId,
  })
}
