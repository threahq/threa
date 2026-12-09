import type { Pool } from "pg"
import { withClient, withTransaction } from "../../db"
import { SyncLogRepository, type LoggedEntry, type SyncLogEntry, type SyncLogEntryInput } from "./repository"
import { sanitizeSyncEntries } from "./sanitize"

export interface CatchUpResult {
  entries: SyncLogEntry[]
  head: bigint
  requiresBootstrap?: boolean
}

export function appendToSyncLog(
  pool: Pool,
  workspaceId: string,
  entries: SyncLogEntryInput[]
): Promise<Map<bigint, LoggedEntry>> {
  return withTransaction(pool, (client) => SyncLogRepository.appendForWorkspace(client, workspaceId, entries))
}

export class SyncService {
  private readonly pool: Pool

  constructor(deps: { pool: Pool }) {
    this.pool = deps.pool
  }

  async catchUp(params: {
    workspaceId: string
    userId: string
    permissionGroups: string[]
    after: bigint
    limit: number
  }): Promise<CatchUpResult> {
    return withClient(this.pool, async (client) => {
      const entries = await SyncLogRepository.listEntriesForUser(client, params)
      const { head, retainedFrom } = await SyncLogRepository.getHeadAndRetainedFrom(client, params.workspaceId)
      if (params.after < retainedFrom) {
        return { entries: [], head, requiresBootstrap: true }
      }
      return {
        entries: await sanitizeSyncEntries(client, {
          workspaceId: params.workspaceId,
          userId: params.userId,
          entries,
        }),
        head,
      }
    })
  }
}
