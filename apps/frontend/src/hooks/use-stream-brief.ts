import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { streamBriefsApi, type StreamBrief } from "@/api"
import { streamKeys } from "./use-streams"

export function useStreamBrief(workspaceId: string, streamId: string) {
  return useQuery({
    queryKey: streamKeys.brief(workspaceId, streamId),
    queryFn: () => streamBriefsApi.get(workspaceId, streamId),
    enabled: !!workspaceId && !!streamId,
    staleTime: 30_000,
  })
}

export function useUpdateStreamBrief(workspaceId: string, streamId: string) {
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (input: { content: string; version: number }) => streamBriefsApi.put(workspaceId, streamId, input),
    showResult: (brief) => {
      queryClient.setQueryData<StreamBrief | null>(streamKeys.brief(workspaceId, streamId), brief)
    },
  })
}
