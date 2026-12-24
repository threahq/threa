import type { Pool } from "pg"
import { SyncLogRepository } from "../sync"
import { BotRepository } from "../public-api"
import { AgentSessionRepository } from "../agents"
import { ActorCopyRepository } from "./actor-copy-repository"
import { StreamConnectionRepository } from "../stream-connections"
import { listSessionOnlyBotIds, listSessionStarters } from "../bot-runtimes"

export async function readBootstrapSyncHead(pool: Pool, workspaceId: string): Promise<bigint> {
  const { head } = await SyncLogRepository.getHeadAndRetainedFrom(pool, workspaceId)
  return head
}

export async function readBootstrapDirectory(pool: Pool, workspaceId: string, userId: string) {
  const botsAndStarters = BotRepository.listVisibleTo(pool, workspaceId, userId).then(async (bots) => {
    const ownBotIds = bots.filter((bot) => bot.ownerUserId === userId).map((bot) => bot.id)
    if (ownBotIds.length === 0) return { bots, sessionStarters: [], sessionOnlyBotIds: [] }
    const [sessionStarters, sessionOnlyBotIds] = await Promise.all([
      listSessionStarters(pool, { workspaceId, ownerUserId: userId }),
      listSessionOnlyBotIds(pool, { workspaceId, botIds: ownBotIds }),
    ])
    return { bots, sessionStarters, sessionOnlyBotIds }
  })
  const [{ bots, sessionStarters, sessionOnlyBotIds }, actorCopies, runningSessions, otherWorkspaces] =
    await Promise.all([
      botsAndStarters,
      ActorCopyRepository.listByWorkspace(pool, workspaceId),
      AgentSessionRepository.listRunningByWorkspace(pool, workspaceId),
      StreamConnectionRepository.listOtherWorkspaces(pool, workspaceId),
    ])
  return { bots, actorCopies, runningSessions, otherWorkspaces, sessionStarters, sessionOnlyBotIds }
}
