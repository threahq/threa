import { useMemo } from "react"
import type { BotRuntimePresenceSummary } from "@threahq/types"
import type { CachedBot } from "@/db/database"
import { useWorkspaceBots } from "@/stores/workspace-store"
import { useCachedStreamBootstrap } from "./use-cached-stream-bootstrap"

export interface ActiveBotPresence {
  bot: CachedBot
  presence: BotRuntimePresenceSummary | null
}

export function useActiveBotPresence(
  workspaceId: string | undefined,
  streamId: string | undefined
): ActiveBotPresence | null {
  const workspaceBots = useWorkspaceBots(workspaceId)

  const bootstrap = useCachedStreamBootstrap(workspaceId ?? "", streamId, (cached) => ({
    botMemberIds: cached.botMemberIds,
    botRuntimePresence: cached.botRuntimePresence,
  }))

  return useMemo(() => {
    const presence = bootstrap?.botRuntimePresence ?? {}
    const botIds = bootstrap?.botMemberIds ?? Object.keys(presence)
    const botId = botIds.find((candidate) => presence[candidate]) ?? botIds[0]
    if (!botId) return null
    const bot = workspaceBots.find((candidate) => candidate.id === botId)
    if (!bot) return null
    return { bot, presence: presence[botId] ?? null }
  }, [bootstrap?.botMemberIds, bootstrap?.botRuntimePresence, workspaceBots])
}
