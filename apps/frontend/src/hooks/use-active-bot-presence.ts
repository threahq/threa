import { useMemo } from "react"
import { BotRuntimeStatuses, BotTraits, type BotRuntimePresenceSummary } from "@threahq/types"
import type { CachedBot } from "@/db/database"
import type { CacheReadableStreamBootstrap } from "@/sync/bootstrap-contract"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { useWorkspaceBots } from "@/stores/workspace-store"
import { useCachedStreamBootstrap } from "./use-cached-stream-bootstrap"
import { useCurrentWorkspaceUserId } from "./use-current-workspace-user-id"
import { useStartableBotIds } from "./use-session-starters"

export interface AgentBot {
  bot: CachedBot
  connected: boolean
}

export function isEligibleAgentBot(bot: CachedBot, userId: string | null): boolean {
  return (
    bot.type === "personal" &&
    userId !== null &&
    bot.ownerUserId === userId &&
    !bot.archivedAt &&
    bot.traits.includes(BotTraits.ACTIVE_SCRATCHPAD)
  )
}

function sessionConnected(presence: BotRuntimePresenceSummary): boolean {
  return presence.status === BotRuntimeStatuses.AVAILABLE || presence.status === BotRuntimeStatuses.BUSY
}

export function useEligibleAgentBots(workspaceId: string): AgentBot[] {
  const bots = useWorkspaceBots(workspaceId)
  const userId = useCurrentWorkspaceUserId(workspaceId)
  const startable = useStartableBotIds(workspaceId)
  return useMemo(
    () =>
      bots.filter((bot) => isEligibleAgentBot(bot, userId)).map((bot) => ({ bot, connected: startable.has(bot.id) })),
    [bots, userId, startable]
  )
}

export function useDefaultAgentBot(workspaceId: string): AgentBot | null {
  const preferences = usePreferencesOptional()?.preferences
  const bots = useWorkspaceBots(workspaceId)
  const startable = useStartableBotIds(workspaceId)
  const userId = preferences?.userId ?? null
  const defaultAgentBotId = preferences?.defaultAgentBotId
  return useMemo(() => {
    const bot = bots.find((candidate) => candidate.id === defaultAgentBotId)
    return bot && isEligibleAgentBot(bot, userId) ? { bot, connected: startable.has(bot.id) } : null
  }, [bots, defaultAgentBotId, userId, startable])
}

const selectBotRuntimePresence = (cached: CacheReadableStreamBootstrap) => cached.botRuntimePresence

export function useActiveBotPresence(
  workspaceId: string | undefined,
  streamId: string | undefined,
  agentBotId: string | null | undefined
): AgentBot | null {
  const workspaceBots = useWorkspaceBots(workspaceId)
  const startable = useStartableBotIds(workspaceId)
  const presenceByBot = useCachedStreamBootstrap(
    workspaceId ?? "",
    agentBotId ? streamId : undefined,
    selectBotRuntimePresence
  )

  return useMemo(() => {
    if (!agentBotId) return null
    const bot = workspaceBots.find((candidate) => candidate.id === agentBotId)
    if (!bot) return null
    const presence = presenceByBot?.[agentBotId]
    const connected = presence ? sessionConnected(presence) : startable.has(agentBotId)
    return { bot, connected }
  }, [agentBotId, workspaceBots, presenceByBot, startable])
}
