import { useEffect, useMemo, useState } from "react"
import { SUPERVISOR_HELD_PRESENCE_TTL_MS, type BotSessionStarter } from "@threahq/types"
import type { CacheReadableWorkspaceBootstrap } from "@/sync/bootstrap-contract"
import { useCachedWorkspaceBootstrap } from "./use-workspaces"

const NO_STARTERS: BotSessionStarter[] = []

const selectSessionStarters = (bootstrap: CacheReadableWorkspaceBootstrap) => bootstrap.sessionStarters ?? NO_STARTERS

export function useStartableBotIds(workspaceId: string | undefined): ReadonlySet<string> {
  const starters = useCachedWorkspaceBootstrap(workspaceId ?? "", selectSessionStarters) ?? NO_STARTERS
  const [lastExpiry, setLastExpiry] = useState(0)

  const { botIds, nextExpiry } = useMemo(() => {
    const now = Math.max(Date.now(), lastExpiry)
    const expiries = starters
      .map((starter) => ({
        botId: starter.botId,
        expiresAt: Date.parse(starter.lastSeenAt) + SUPERVISOR_HELD_PRESENCE_TTL_MS,
      }))
      .filter(({ expiresAt }) => expiresAt > now)
    return {
      botIds: new Set(expiries.map(({ botId }) => botId)),
      nextExpiry: expiries.length > 0 ? Math.min(...expiries.map(({ expiresAt }) => expiresAt)) : null,
    }
  }, [starters, lastExpiry])

  useEffect(() => {
    if (nextExpiry === null) return
    const timer = setTimeout(() => setLastExpiry(nextExpiry), Math.max(0, nextExpiry - Date.now()))
    return () => clearTimeout(timer)
  }, [nextExpiry])

  return botIds
}
