import { useQuery } from "@tanstack/react-query"
import { subagentsApi } from "@/api"

export const subagentKeys = {
  all: ["subagents"] as const,
  run: (workspaceId: string, subagentId: string) => [...subagentKeys.all, "run", workspaceId, subagentId] as const,
}

export function useSubagentRun(workspaceId: string, subagentId: string | null, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: subagentKeys.run(workspaceId, subagentId ?? ""),
    queryFn: () => subagentsApi.get(workspaceId, subagentId!),
    enabled: !!workspaceId && !!subagentId && (options?.enabled ?? true),
    staleTime: 30_000,
  })
}
