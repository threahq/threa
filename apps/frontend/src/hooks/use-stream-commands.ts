import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { useCachedStreamBootstrap } from "@/hooks/use-cached-stream-bootstrap"
import { StreamTypes, type CommandInfo } from "@threahq/types"
import { commandsApi } from "@/api"
import type { CachedStream } from "@/db"
import { useStreamFromStore } from "@/stores/stream-store"
import { isServerStreamId } from "@/lib/stream-ids"
import { useWorkspaceMetadata } from "@/stores/workspace-store"
import { useDraftScratchpadsFromStore } from "@/stores/draft-store"
import { useBotStarterCommands } from "./use-session-starters"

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
    enabled: !!workspaceId && !!streamId && isServerStreamId(streamId) && bootstrapCommands === undefined,
    staleTime: 0,
    refetchOnMount: true,
    gcTime: 5 * 60_000,
  })

  const streamCommands = bootstrapCommands ?? fetchedCommands
  const draftAgentBotId = useDraftScratchpadsFromStore(workspaceId).find((draft) => draft.id === streamId)?.agentBotId
  const streamAgentBotId = useStreamFromStore(workspaceId, streamId, pickScratchpadAgentBot)?.agentBotId
  const starterCommands = useBotStarterCommands(
    workspaceId,
    draftAgentBotId ?? (streamCommands === undefined ? streamAgentBotId : undefined)
  )

  return useMemo(() => {
    const effective = resolveEffectiveCommandInfos(metadata?.commands, streamCommands)
    const names = new Set(effective.map((command) => command.name))
    return [...effective, ...starterCommands.filter((command) => !names.has(command.name))]
  }, [metadata?.commands, streamCommands, starterCommands])
}

function pickScratchpadAgentBot(row: CachedStream): { agentBotId: string | null } {
  return { agentBotId: row.type === StreamTypes.SCRATCHPAD ? (row.agentBotId ?? null) : null }
}
