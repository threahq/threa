import { useQuery, useQueryClient } from "@tanstack/react-query"
import { contextBagApi, type StreamContextBagResponse } from "@/api"
import { streamKeys } from "./use-streams"
import { readCachedStreamBootstrap } from "./use-cached-stream-bootstrap"
import { streamHydrationFallback } from "@/sync/bootstrap-contract"

const EMPTY_RESPONSE: StreamContextBagResponse = { bag: null, refs: [] }

export const streamContextBagKey = (workspaceId: string, streamId: string) =>
  ["streamContextBag", workspaceId, streamId] as const

export function useStreamContextBag(workspaceId: string, streamId: string | null | undefined) {
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: streamId ? streamContextBagKey(workspaceId, streamId) : ["streamContextBag", workspaceId, "none"],
    queryFn: () => (streamId ? contextBagApi.getForStream(workspaceId, streamId) : Promise.resolve(EMPTY_RESPONSE)),
    enabled: Boolean(streamId),
    staleTime: 60_000,
    initialData: () => {
      if (!streamId) return undefined
      const bootstrap = readCachedStreamBootstrap(
        queryClient,
        workspaceId,
        streamId,
        streamHydrationFallback(["contextBag"])
      )
      return bootstrap?.contextBag as StreamContextBagResponse | undefined
    },
    initialDataUpdatedAt: () => {
      if (!streamId) return undefined
      return queryClient.getQueryState(streamKeys.bootstrap(workspaceId, streamId))?.dataUpdatedAt
    },
  })
}
