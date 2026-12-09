import type { BotProfileStream, StreamType } from "@threahq/types"
import type { Querier } from "../../db"
import { sql, composeSql } from "../../db"
import { archiveStatusSql, effectivelyArchivedSql, type ArchiveStatus } from "@threahq/record"
import { streamAccessPredicateSql } from "../streams"

export const BotChannelAccessRepository = {
  async filterGrantedStreamIds(
    db: Querier,
    workspaceId: string,
    botId: string,
    streamIds: readonly string[]
  ): Promise<Set<string>> {
    if (streamIds.length === 0) return new Set()
    const result = await db.query<{ stream_id: string }>(sql`
      SELECT stream_id
      FROM bot_channel_access
      WHERE workspace_id = ${workspaceId}
        AND bot_id = ${botId}
        AND stream_id = ANY(${streamIds as string[]})
    `)
    return new Set(result.rows.map((row) => row.stream_id))
  },

  async getGrantedStreamIds(
    db: Querier,
    workspaceId: string,
    botId: string,
    options: { archiveStatus?: ArchiveStatus[] } = {}
  ): Promise<string[]> {
    const archiveCondition = archiveStatusSql("s", options.archiveStatus, { archivedIncludesSealed: true })
    const result = await db.query<{ stream_id: string }>(sql`
      SELECT a.stream_id FROM bot_channel_access a
      JOIN streams s ON s.id = a.stream_id AND s.workspace_id = a.workspace_id
      WHERE a.workspace_id = ${workspaceId}
        AND a.bot_id = ${botId}
        AND ${sql.raw(archiveCondition)}
    `)
    return result.rows.map((r) => r.stream_id)
  },

  async grantAccess(
    db: Querier,
    params: { id: string; workspaceId: string; botId: string; streamId: string; grantedBy: string }
  ): Promise<boolean> {
    const result = await db.query(sql`
      INSERT INTO bot_channel_access (id, workspace_id, bot_id, stream_id, granted_by)
      VALUES (${params.id}, ${params.workspaceId}, ${params.botId}, ${params.streamId}, ${params.grantedBy})
      ON CONFLICT (workspace_id, bot_id, stream_id) DO NOTHING
      RETURNING id
    `)
    return result.rowCount === 1
  },

  async revokeAccess(db: Querier, workspaceId: string, botId: string, streamId: string): Promise<boolean> {
    const result = await db.query(sql`
      DELETE FROM bot_channel_access
      WHERE workspace_id = ${workspaceId}
        AND bot_id = ${botId}
        AND stream_id = ${streamId}
      RETURNING id
    `)
    return (result.rowCount ?? 0) > 0
  },

  async revokeAllByBot(db: Querier, workspaceId: string, botId: string): Promise<void> {
    await db.query(sql`
      DELETE FROM bot_channel_access
      WHERE workspace_id = ${workspaceId}
        AND bot_id = ${botId}
    `)
  },

  async getReadAsOwnerDelegate(db: Querier, workspaceId: string, botId: string): Promise<string | null> {
    const result = await db.query<{ owner_user_id: string }>(sql`
      SELECT b.owner_user_id
      FROM bots b
      JOIN users u ON u.workspace_id = b.workspace_id AND u.id = b.owner_user_id
      WHERE b.workspace_id = ${workspaceId}
        AND b.id = ${botId}
        AND b.type = 'personal'
        AND b.reads_as_owner
        AND b.archived_at IS NULL
    `)
    return result.rows[0]?.owner_user_id ?? null
  },

  async hasGrant(db: Querier, workspaceId: string, botId: string, streamId: string): Promise<boolean> {
    const result = await db.query(sql`
      SELECT EXISTS(
        SELECT 1 FROM bot_channel_access
        WHERE workspace_id = ${workspaceId} AND bot_id = ${botId} AND stream_id = ${streamId}
      ) AS granted
    `)
    return result.rows[0].granted
  },

  async lockGrants(
    db: Querier,
    workspaceId: string,
    botId: string,
    rootStreamIds: readonly string[]
  ): Promise<Set<string>> {
    const stableIds = [...new Set(rootStreamIds)].sort()
    if (stableIds.length === 0) return new Set()
    const result = await db.query<{ stream_id: string }>(sql`
      SELECT stream_id
      FROM bot_channel_access
      WHERE workspace_id = ${workspaceId}
        AND bot_id = ${botId}
        AND stream_id = ANY(${stableIds})
      ORDER BY stream_id
      FOR UPDATE
    `)
    return new Set(result.rows.map((row) => row.stream_id))
  },

  async getGrantedBotIds(db: Querier, workspaceId: string, streamId: string): Promise<string[]> {
    const result = await db.query<{ bot_id: string }>(sql`
      SELECT a.bot_id FROM bot_channel_access a
      JOIN bots b ON b.id = a.bot_id AND b.workspace_id = a.workspace_id
      WHERE a.workspace_id = ${workspaceId}
        AND a.stream_id = ${streamId}
        AND b.archived_at IS NULL
    `)
    return result.rows.map((r) => r.bot_id)
  },

  async listGrants(
    db: Querier,
    workspaceId: string,
    botId: string
  ): Promise<Array<{ streamId: string; grantedBy: string; grantedAt: Date }>> {
    const result = await db.query<{ stream_id: string; granted_by: string; granted_at: Date }>(sql`
      SELECT a.stream_id, a.granted_by, a.granted_at
      FROM bot_channel_access a
      JOIN streams s ON s.id = a.stream_id AND s.workspace_id = a.workspace_id
      WHERE a.workspace_id = ${workspaceId}
        AND a.bot_id = ${botId}
        AND NOT ${sql.raw(effectivelyArchivedSql("s"))}
      ORDER BY a.granted_at DESC
    `)
    return result.rows.map((r) => ({ streamId: r.stream_id, grantedBy: r.granted_by, grantedAt: r.granted_at }))
  },

  async listGrantedStreamsVisibleTo(
    db: Querier,
    workspaceId: string,
    botId: string,
    userId: string
  ): Promise<BotProfileStream[]> {
    const result = await db.query<{
      id: string
      type: StreamType
      slug: string | null
      display_name: string | null
      parent_stream_id: string | null
    }>(composeSql`
      SELECT s.id, s.type, s.slug, s.display_name, s.parent_stream_id
      FROM bot_channel_access a
      JOIN streams s ON s.id = a.stream_id AND s.workspace_id = a.workspace_id
      WHERE a.workspace_id = ${workspaceId}
        AND a.bot_id = ${botId}
        AND ${sql`NOT ${sql.raw(effectivelyArchivedSql("s"))}`}
        AND ${streamAccessPredicateSql(workspaceId, userId, "a.stream_id")}
      ORDER BY a.granted_at DESC
    `)
    return result.rows.map((r) => ({
      id: r.id,
      type: r.type,
      slug: r.slug,
      displayName: r.display_name,
      parentStreamId: r.parent_stream_id,
    }))
  },
}
