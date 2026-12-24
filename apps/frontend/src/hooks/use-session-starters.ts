import { useEffect, useMemo, useState } from "react"
import {
  SUPERVISOR_HELD_PRESENCE_TTL_MS,
  type BotSessionStarter,
  type CommandArgumentSuggestion,
  type CommandInfo,
} from "@threahq/types"
import { useWorkspaceMetadata } from "@/stores/workspace-store"

const NO_STARTERS: never[] = []
const NO_SUGGESTIONS: CommandArgumentSuggestion[] = []
const NO_COMMANDS: CommandInfo[] = []

function useFreshSessionStarters(workspaceId: string | undefined): BotSessionStarter[] {
  const starters = useWorkspaceMetadata(workspaceId)?.sessionStarters ?? NO_STARTERS
  const [lastExpiry, setLastExpiry] = useState(0)

  const { fresh, nextExpiry } = useMemo(() => {
    const now = Math.max(Date.now(), lastExpiry)
    const expiries = starters
      .map((starter) => ({ starter, expiresAt: Date.parse(starter.lastSeenAt) + SUPERVISOR_HELD_PRESENCE_TTL_MS }))
      .filter(({ expiresAt }) => expiresAt > now)
    return {
      fresh: expiries.map(({ starter }) => starter),
      nextExpiry: expiries.length > 0 ? Math.min(...expiries.map(({ expiresAt }) => expiresAt)) : null,
    }
  }, [starters, lastExpiry])

  useEffect(() => {
    if (nextExpiry === null) return
    const timer = setTimeout(() => setLastExpiry(nextExpiry), Math.max(0, nextExpiry - Date.now()))
    return () => clearTimeout(timer)
  }, [nextExpiry])

  return fresh
}

export function useStartableBotIds(workspaceId: string | undefined): ReadonlySet<string> {
  const fresh = useFreshSessionStarters(workspaceId)
  return useMemo(() => new Set(fresh.map(({ botId }) => botId)), [fresh])
}

export function useSessionOnlyBotIds(workspaceId: string | undefined): ReadonlySet<string> {
  const ids = useWorkspaceMetadata(workspaceId)?.sessionOnlyBotIds
  return useMemo(() => new Set(ids), [ids])
}

export function useFreshStarter(
  workspaceId: string | undefined,
  botId: string | null | undefined
): BotSessionStarter | undefined {
  const fresh = useFreshSessionStarters(workspaceId)
  return useMemo(() => (botId ? fresh.find((starter) => starter.botId === botId) : undefined), [fresh, botId])
}

export function useBotModelSuggestions(
  workspaceId: string | undefined,
  botId: string | null | undefined
): CommandArgumentSuggestion[] {
  return useFreshStarter(workspaceId, botId)?.modelSuggestions ?? NO_SUGGESTIONS
}

export function useBotStarterCommands(
  workspaceId: string | undefined,
  botId: string | null | undefined
): CommandInfo[] {
  return useFreshStarter(workspaceId, botId)?.commands ?? NO_COMMANDS
}
