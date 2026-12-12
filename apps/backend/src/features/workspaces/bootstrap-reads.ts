import type { Pool } from "pg"
import { SyncLogRepository } from "../sync"
import { BotRepository } from "../public-api"
import { AgentSessionRepository } from "../agents"
import { ActorCopyRepository } from "./actor-copy-repository"
import { StreamConnectionRepository } from "../stream-connections"
import { listSessionStarters } from "../bot-runtimes"

export async function readBootstrapSyncHead(pool: Pool, workspaceId: string): Promise<bigint> {
  const { head } = await SyncLogRepository.getHeadAndRetainedFrom(pool, workspaceId)
  return head
}

export async function readBootstrapDirectory(pool: Pool, workspaceId: string, userId: string) {
  const [bots, actorCopies, runningSessions, otherWorkspaces, sessionStarters] = await Promise.all([
    BotRepository.listVisibleTo(pool, workspaceId, userId),
    ActorCopyRepository.listByWorkspace(pool, workspaceId),
    AgentSessionRepository.listRunningByWorkspace(pool, workspaceId),
    StreamConnectionRepository.listOtherWorkspaces(pool, workspaceId),
    listSessionStarters(pool, { workspaceId, ownerUserId: userId }),
  ])
  return { bots, actorCopies, runningSessions, otherWorkspaces, sessionStarters }
}
