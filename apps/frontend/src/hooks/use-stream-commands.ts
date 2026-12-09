import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { useCachedStreamBootstrap } from "@/hooks/use-cached-stream-bootstrap"
import type { CommandInfo } from "@threahq/types"
import { commandsApi } from "@/api"
import { isDraftId } from "@/hooks/use-coordinated-stream-queries"
import { useWorkspaceMetadata } from "@/stores/workspace-store"

export const commandKeys = {
  forStream: (workspaceId: string, streamId: string) => ["commands", "stream", workspaceId, streamId] as const,
}

export function resolveEffectiveCommandInfos(
  workspaceCommands: readonly CommandInfo[] | undefined,
  streamCommands: readonly CommandInfo[] | undefined
): readonly CommandInfo[] {
  return streamCommands ?? workspaceCommands ?? []
}

export function useStreamCommands(workspaceId: string | undefined, streamId: string | undefined): CommandInfo[] {
  const metadata = useWorkspaceMetadata(workspaceId)
  const bootstrapCommands = useCachedStreamBootstrap(
    workspaceId ?? "",
    workspaceId ? streamId : undefined,
    (bootstrap) => bootstrap.commands
  )
  const { data: fetchedCommands } = useQuery({
    queryKey: commandKeys.forStream(workspaceId ?? "", streamId ?? ""),
    queryFn: () => commandsApi.listForStream(workspaceId!, streamId!),
    enabled: !!workspaceId && !!streamId && !isDraftId(streamId) && bootstrapCommands === undefined,
    staleTime: 0,
    refetchOnMount: true,
    gcTime: 5 * 60_000,
  })

  return useMemo(
    () => [...resolveEffectiveCommandInfos(metadata?.commands, bootstrapCommands ?? fetchedCommands)],
    [metadata?.commands, bootstrapCommands, fetchedCommands]
  )
}
