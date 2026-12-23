import { useCallback, useMemo } from "react"
import { BotRuntimeStatuses, BotTraits, type BotRuntimePresenceSummary, type UserPreferences } from "@threahq/types"
import type { CachedBot } from "@/db/database"
import type { CacheReadableStreamBootstrap } from "@/sync/bootstrap-contract"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { useWorkspaceBots } from "@/stores/workspace-store"
import { useCachedStreamBootstrap } from "./use-cached-stream-bootstrap"
import { useCurrentWorkspaceUserId } from "./use-current-workspace-user-id"
import { useSessionOnlyBotIds, useStartableBotIds } from "./use-session-starters"

export interface AgentBot {
  bot: CachedBot
  connected: boolean
  canStart: boolean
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

type AgentPreferences = Pick<UserPreferences, "defaultAgentBotId" | "defaultAgentModel" | "lastAgentBotId"> & {
  userId: string | null
}

export interface NewScratchpadBot {
  bot: CachedBot
  agentModel: string | undefined
}

export function resolveNewScratchpadBot(
  preferences: AgentPreferences,
  bots: readonly (CachedBot | undefined)[]
): NewScratchpadBot | null {
  const candidates = [
    { botId: preferences.defaultAgentBotId, agentModel: preferences.defaultAgentModel ?? undefined },
    { botId: preferences.lastAgentBotId, agentModel: undefined },
  ]
  for (const { botId, agentModel } of candidates) {
    const bot = botId ? bots.find((candidate) => candidate?.id === botId) : undefined
    if (bot && isEligibleAgentBot(bot, preferences.userId)) return { bot, agentModel }
  }
  return null
}

export function defaultModelForPickedBot(
  preferences: Pick<UserPreferences, "defaultAgentBotId" | "defaultAgentModel"> | null | undefined,
  botId: string | null
): string | undefined {
  if (!botId || botId !== preferences?.defaultAgentBotId) return undefined
  return preferences.defaultAgentModel ?? undefined
}

export function sessionConnected(presence: BotRuntimePresenceSummary): boolean {
  return presence.status === BotRuntimeStatuses.AVAILABLE || presence.status === BotRuntimeStatuses.BUSY
}

function useAgentBotOf(workspaceId: string | undefined): (bot: CachedBot, linked?: boolean) => AgentBot {
  const startable = useStartableBotIds(workspaceId)
  const sessionOnly = useSessionOnlyBotIds(workspaceId)
  return useCallback(
    (bot, linked = false) => {
      const connected = linked || startable.has(bot.id)
      return { bot, connected, canStart: connected || !sessionOnly.has(bot.id) }
    },
    [startable, sessionOnly]
  )
}

export function useEligibleAgentBots(workspaceId: string): AgentBot[] {
  const bots = useWorkspaceBots(workspaceId)
  const userId = useCurrentWorkspaceUserId(workspaceId)
  const agentBotOf = useAgentBotOf(workspaceId)
  return useMemo(
    () => bots.filter((bot) => isEligibleAgentBot(bot, userId)).map((bot) => agentBotOf(bot)),
    [bots, userId, agentBotOf]
  )
}

export function useDefaultAgentBot(workspaceId: string): AgentBot | null {
  const preferences = usePreferencesOptional()?.preferences
  const bots = useWorkspaceBots(workspaceId)
  const agentBotOf = useAgentBotOf(workspaceId)
  const userId = preferences?.userId ?? null
  const defaultAgentBotId = preferences?.defaultAgentBotId ?? null
  const lastAgentBotId = preferences?.lastAgentBotId ?? null
  return useMemo(() => {
    const resolved = resolveNewScratchpadBot(
      { userId, defaultAgentBotId, defaultAgentModel: null, lastAgentBotId },
      bots
    )
    return resolved ? agentBotOf(resolved.bot) : null
  }, [bots, defaultAgentBotId, lastAgentBotId, userId, agentBotOf])
}

export const selectBotRuntimePresence = (cached: CacheReadableStreamBootstrap) => cached.botRuntimePresence

export function useActiveBotPresence(
  workspaceId: string | undefined,
  streamId: string | undefined,
  agentBotId: string | null | undefined
): AgentBot | null {
  const workspaceBots = useWorkspaceBots(workspaceId)
  const agentBotOf = useAgentBotOf(workspaceId)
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
    return agentBotOf(bot, !!presence && sessionConnected(presence))
  }, [agentBotId, workspaceBots, presenceByBot, agentBotOf])
}
