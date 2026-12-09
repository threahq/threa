import { useQuery } from "@tanstack/react-query"
import { docKeys, docsApi } from "@/api/docs"

export function useDocList(workspaceId: string, { archived }: { archived: boolean }) {
  return useQuery({
    queryKey: archived ? docKeys.archivedList(workspaceId) : docKeys.list(workspaceId),
    queryFn: () => docsApi.list(workspaceId, { archived }),
    staleTime: 30_000,
    refetchOnMount: "always",
  })
}
