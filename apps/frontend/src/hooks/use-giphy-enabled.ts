import { useQuery } from "@tanstack/react-query"
import { giphyApi } from "@/api"

export const giphyKeys = {
  config: (workspaceId: string) => ["giphy", "config", workspaceId] as const,
}

export function useGiphyEnabled(workspaceId: string | undefined): boolean {
  const { data } = useQuery({
    queryKey: giphyKeys.config(workspaceId ?? ""),
    queryFn: ({ signal }) => giphyApi.getConfig(workspaceId!, { signal }),
    enabled: !!workspaceId,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  })
  return data?.enabled ?? false
}
