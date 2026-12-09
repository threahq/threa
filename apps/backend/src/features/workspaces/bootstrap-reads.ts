import type { Pool } from "pg"
import { SyncLogRepository } from "../sync"
import { BotRepository } from "../public-api"
import { AgentSessionRepository } from "../agents"
import { ActorCopyRepository } from "./actor-copy-repository"
import { StreamConnectionRepository } from "../stream-connections"

export async function readBootstrapSyncHead(pool: Pool, workspaceId: string): Promise<bigint> {
  const { head } = await SyncLogRepository.getHeadAndRetainedFrom(pool, workspaceId)
  return head
}

export async function readBootstrapDirectory(pool: Pool, workspaceId: string, userId: string) {
  const [bots, actorCopies, runningSessions, otherWorkspaces] = await Promise.all([
    BotRepository.listVisibleTo(pool, workspaceId, userId),
    ActorCopyRepository.listByWorkspace(pool, workspaceId),
    AgentSessionRepository.listRunningByWorkspace(pool, workspaceId),
    StreamConnectionRepository.listOtherWorkspaces(pool, workspaceId),
  ])
  return { bots, actorCopies, runningSessions, otherWorkspaces }
}
