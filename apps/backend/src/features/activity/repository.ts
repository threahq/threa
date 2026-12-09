import type { QueryConfig } from "pg"
import type { Querier } from "../../db"
import { sql, composeSql } from "../../db"
import { activityId } from "../../lib/id"
import { effectivelyArchivedSql } from "@threahq/record"
import { listAccessibleStreamIds, streamAccessPredicateSql } from "../streams"
import { ActivityTypes, MENTION_ACTIVITY_TYPES } from "@threahq/types"

interface ActivityRow {
  id: string
  workspace_id: string
  user_id: string
  activity_type: string
  stream_id: string | null
  message_id: string | null
  actor_id: string
  actor_type: string
  context: Record<string, unknown>
  read_at: Date | null
  created_at: Date
  is_self: boolean
  emoji: string | null
}

export interface Activity {
  id: string
  workspaceId: string
  userId: string
  activityType: string
  streamId: string | null
  messageId: string | null
  actorId: string
  actorType: string
  context: Record<string, unknown>
  readAt: Date | null
  createdAt: Date
  isSelf: boolean
  emoji: string | null
}

export interface ClearedActivity {
  activityId: string
  streamId: string | null
}

interface ClearedActivityRow {
  activity_id: string
  stream_id: string | null
}

export interface InsertActivityParams {
  workspaceId: string
  userId: string
  activityType: string
  streamId: string | null
  messageId: string | null
  actorId: string
  actorType: string
  context?: Record<string, unknown>
  isSelf?: boolean
  emoji?: string | null
}

export interface InsertActivityBatchParams {
  workspaceId: string
  userIds: string[]
  activityType: string
  streamId: string
  messageId: string
  actorId: string
  actorType: string
  context?: Record<string, unknown>
  isSelf?: boolean
  readUserIds?: ReadonlySet<string>
  emoji?: string | null
}

const MENTION_TYPES = [...MENTION_ACTIVITY_TYPES]

const USER_ACTIVITY_COLUMNS =
  "id, workspace_id, user_id, activity_type, stream_id, message_id, actor_id, actor_type, context, read_at, created_at, is_self, emoji"

function mapRowToActivity(row: ActivityRow): Activity {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    activityType: row.activity_type,
    streamId: row.stream_id,
    messageId: row.message_id,
    actorId: row.actor_id,
    actorType: row.actor_type,
    context: row.context,
    readAt: row.read_at,
    createdAt: row.created_at,
    isSelf: row.is_self,
    emoji: row.emoji,
  }
}

const STREAM_NOT_SEALED = sql.raw(`(user_activity.stream_id IS NULL OR NOT EXISTS (
  SELECT 1 FROM streams s
  WHERE s.id = user_activity.stream_id
    AND s.workspace_id = user_activity.workspace_id
    AND ${effectivelyArchivedSql("s")}
))`)

function streamReadableSql(workspaceId: string, userId: string): QueryConfig {
  return composeSql`(user_activity.stream_id IS NULL OR ${streamAccessPredicateSql(workspaceId, userId, "user_activity.stream_id")})`
}

function conflictClauseFor(activityType: string) {
  if (activityType === ActivityTypes.REACTION) {
    return sql.raw(
      "ON CONFLICT (workspace_id, user_id, message_id, actor_id, emoji) WHERE activity_type = 'reaction' DO UPDATE SET read_at = COALESCE(user_activity.read_at, EXCLUDED.read_at)"
    )
  }
  if (activityType === ActivityTypes.SAVED_REMINDER || activityType === ActivityTypes.MISSED_CALL) {
    return sql.raw("")
  }
  return sql.raw(
    "ON CONFLICT (workspace_id, user_id, message_id, activity_type, actor_id) WHERE activity_type NOT IN ('reaction', 'saved_reminder') DO UPDATE SET read_at = COALESCE(user_activity.read_at, EXCLUDED.read_at)"
  )
}

export const ActivityRepository = {
  async insert(db: Querier, params: InsertActivityParams): Promise<Activity | null> {
    const id = activityId()
    const isSelf = params.isSelf ?? false
    const readAt = isSelf ? new Date() : null
    const emoji = params.emoji ?? null
    const result = await db.query<ActivityRow>(sql`
      INSERT INTO user_activity (
        id, workspace_id, user_id, activity_type, stream_id, message_id,
        actor_id, actor_type, context, is_self, read_at, emoji
      )
      SELECT
        ${id},
        ${params.workspaceId},
        ${params.userId},
        ${params.activityType},
        ${params.streamId},
        ${params.messageId},
        ${params.actorId},
        ${params.actorType},
        ${JSON.stringify(params.context ?? {})}::jsonb,
        ${isSelf},
        ${readAt}::timestamptz,
        ${emoji}
      WHERE NOT EXISTS (
        SELECT 1 FROM users u
        WHERE u.workspace_id = ${params.workspaceId} AND u.id = ${params.userId} AND u.origin_workspace_id IS NOT NULL
      )
      ${conflictClauseFor(params.activityType)}
      RETURNING ${sql.raw(USER_ACTIVITY_COLUMNS)}
    `)
    return result.rows[0] ? mapRowToActivity(result.rows[0]) : null
  },

  async insertBatch(db: Querier, params: InsertActivityBatchParams): Promise<Activity[]> {
    if (params.userIds.length === 0) return []

    const ids = params.userIds.map(() => activityId())
    const contextJson = JSON.stringify(params.context ?? {})
    const isSelf = params.isSelf ?? false
    const emoji = params.emoji ?? null
    const nowIso = new Date().toISOString()
    const readAt = params.userIds.map((userId) => (isSelf || params.readUserIds?.has(userId) ? nowIso : null))

    const result = await db.query<ActivityRow>(sql`
      INSERT INTO user_activity (
        id, workspace_id, user_id, activity_type, stream_id, message_id,
        actor_id, actor_type, context, is_self, read_at, emoji
      )
      SELECT
        id, workspace_id, user_id, activity_type, stream_id, message_id,
        actor_id, actor_type, context, ${isSelf}, read_at, ${emoji}
      FROM UNNEST(
        ${ids}::text[],
        ${params.userIds.map(() => params.workspaceId)}::text[],
        ${params.userIds}::text[],
        ${params.userIds.map(() => params.activityType)}::text[],
        ${params.userIds.map(() => params.streamId)}::text[],
        ${params.userIds.map(() => params.messageId)}::text[],
        ${params.userIds.map(() => params.actorId)}::text[],
        ${params.userIds.map(() => params.actorType)}::text[],
        ${params.userIds.map(() => contextJson)}::jsonb[],
        ${readAt}::timestamptz[]
      ) AS t(id, workspace_id, user_id, activity_type, stream_id, message_id, actor_id, actor_type, context, read_at)
      WHERE NOT EXISTS (
        SELECT 1 FROM users u
        WHERE u.workspace_id = t.workspace_id AND u.id = t.user_id AND u.origin_workspace_id IS NOT NULL
      )
      ${conflictClauseFor(params.activityType)}
      RETURNING ${sql.raw(USER_ACTIVITY_COLUMNS)}
    `)
    return result.rows.map(mapRowToActivity)
  },

  async listByUser(
    db: Querier,
    userId: string,
    workspaceId: string,
    opts?: { limit?: number; cursor?: string; unreadOnly?: boolean; mineOnly?: boolean; othersOnly?: boolean }
  ): Promise<Activity[]> {
    const limit = opts?.limit ?? 50
    const hasCursor = opts?.cursor !== undefined
    const cursor = opts?.cursor ?? ""
    const unreadOnly = opts?.unreadOnly ?? false
    const mineOnly = opts?.mineOnly ?? false
    const othersOnly = opts?.othersOnly ?? false

    const result = await db.query<ActivityRow>(composeSql`
      SELECT ${sql`${sql.raw(USER_ACTIVITY_COLUMNS)}`}
      FROM user_activity
      WHERE user_id = ${userId}
        AND workspace_id = ${workspaceId}
        AND (${!unreadOnly} OR read_at IS NULL)
        AND (${!mineOnly} OR is_self = TRUE)
        AND (${!othersOnly} OR is_self = FALSE)
        AND ${sql`${STREAM_NOT_SEALED}`}
        AND ${streamReadableSql(workspaceId, userId)}
        AND (${!hasCursor} OR created_at < (
          SELECT created_at FROM user_activity
          WHERE id = ${cursor} AND user_id = ${userId} AND workspace_id = ${workspaceId}
        ))
      ORDER BY created_at DESC
      LIMIT ${limit}
    `)
    return result.rows.map(mapRowToActivity)
  },

  async countUnreadGrouped(
    db: Querier,
    userId: string,
    workspaceId: string
  ): Promise<{ mentionsByStream: Map<string, number>; totalByStream: Map<string, number>; total: number }> {
    const result = await db.query<{ stream_id: string; mention_count: string; total_count: string }>(sql`
      SELECT
        stream_id,
        COUNT(*) FILTER (WHERE activity_type = ANY(${MENTION_TYPES}::text[]))::text AS mention_count,
        COUNT(*)::text AS total_count
      FROM user_activity
      WHERE user_id = ${userId}
        AND workspace_id = ${workspaceId}
        AND read_at IS NULL
        AND is_self = FALSE
        AND ${STREAM_NOT_SEALED}
      GROUP BY stream_id
    `)
    const readable = await listAccessibleStreamIds(
      db,
      workspaceId,
      userId,
      result.rows.flatMap((row) => (row.stream_id ? [row.stream_id] : []))
    )
    const mentionsByStream = new Map<string, number>()
    const totalByStream = new Map<string, number>()
    let total = 0
    for (const row of result.rows.filter((r) => r.stream_id === null || readable.has(r.stream_id))) {
      const mentions = Number(row.mention_count)
      const count = Number(row.total_count)
      if (mentions > 0) mentionsByStream.set(row.stream_id, mentions)
      totalByStream.set(row.stream_id, count)
      total += count
    }
    return { mentionsByStream, totalByStream, total }
  },

  async countUnreadForStream(
    db: Querier,
    userId: string,
    workspaceId: string,
    streamId: string
  ): Promise<{ mentionCount: number; totalCount: number }> {
    const result = await db.query<{ mention_count: string; total_count: string }>(composeSql`
      SELECT
        COUNT(*) FILTER (WHERE activity_type = ANY(${MENTION_TYPES}::text[]))::text AS mention_count,
        COUNT(*)::text AS total_count
      FROM user_activity
      WHERE user_id = ${userId}
        AND workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND read_at IS NULL
        AND is_self = FALSE
        AND ${streamReadableSql(workspaceId, userId)}
    `)

    const row = result.rows[0]
    return {
      mentionCount: Number(row?.mention_count ?? 0),
      totalCount: Number(row?.total_count ?? 0),
    }
  },

  async markAsRead(
    db: Querier,
    workspaceId: string,
    userId: string,
    activityId: string
  ): Promise<ClearedActivity | null> {
    const result = await db.query<ClearedActivityRow>(sql`
      UPDATE user_activity
      SET read_at = NOW()
      WHERE workspace_id = ${workspaceId}
        AND id = ${activityId}
        AND user_id = ${userId}
        AND read_at IS NULL
      RETURNING id AS activity_id, stream_id
    `)
    const row = result.rows[0]
    return row ? { activityId: row.activity_id, streamId: row.stream_id } : null
  },

  async findMentionedMessageIds(
    db: Querier,
    workspaceId: string,
    userId: string,
    messageIds: string[]
  ): Promise<Set<string>> {
    if (messageIds.length === 0) return new Set()
    const result = await db.query<{ message_id: string }>(sql`
      SELECT DISTINCT message_id FROM user_activity
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND activity_type = ${ActivityTypes.MENTION}
        AND message_id = ANY(${messageIds}::text[])
    `)
    return new Set(result.rows.map((row) => row.message_id))
  },

  async markMessagesAsRead(db: Querier, workspaceId: string, userId: string, messageIds: string[]): Promise<number> {
    if (messageIds.length === 0) return 0
    const result = await db.query(sql`
      UPDATE user_activity
      SET read_at = NOW()
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND message_id = ANY(${messageIds}::text[])
        AND read_at IS NULL
    `)
    return result.rowCount ?? 0
  },

  async markStreamAsRead(
    db: Querier,
    workspaceId: string,
    userId: string,
    streamId: string
  ): Promise<ClearedActivity[]> {
    const result = await db.query<ClearedActivityRow>(sql`
      UPDATE user_activity
      SET read_at = NOW()
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND stream_id = ${streamId}
        AND read_at IS NULL
      RETURNING id AS activity_id, stream_id
    `)
    return result.rows.map((row) => ({ activityId: row.activity_id, streamId: row.stream_id }))
  },

  async markStreamsAsRead(
    db: Querier,
    workspaceId: string,
    userId: string,
    streamIds: string[]
  ): Promise<ClearedActivity[]> {
    if (streamIds.length === 0) return []
    const result = await db.query<ClearedActivityRow>(sql`
      UPDATE user_activity
      SET read_at = NOW()
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND stream_id = ANY(${streamIds}::text[])
        AND read_at IS NULL
      RETURNING id AS activity_id, stream_id
    `)
    return result.rows.map((row) => ({ activityId: row.activity_id, streamId: row.stream_id }))
  },

  async markAllAsRead(db: Querier, workspaceId: string, userId: string): Promise<ClearedActivity[]> {
    const result = await db.query<ClearedActivityRow>(composeSql`
      UPDATE user_activity
      SET read_at = NOW()
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND read_at IS NULL
        AND ${streamReadableSql(workspaceId, userId)}
      RETURNING id AS activity_id, stream_id
    `)
    return result.rows.map((row) => ({ activityId: row.activity_id, streamId: row.stream_id }))
  },

  async findStillUnreadIds(db: Querier, workspaceId: string, activityIds: string[]): Promise<Set<string>> {
    if (activityIds.length === 0) return new Set()
    const result = await db.query<{ id: string }>(sql`
      SELECT id FROM user_activity
      WHERE workspace_id = ${workspaceId}
        AND id = ANY(${activityIds}::text[])
        AND read_at IS NULL
      FOR SHARE
    `)
    return new Set(result.rows.map((row) => row.id))
  },

  async findForUser(
    db: Querier,
    workspaceId: string,
    userId: string,
    activityId: string
  ): Promise<{ activity: Activity; streamSealed: boolean } | null> {
    const result = await db.query<ActivityRow & { stream_not_sealed: boolean }>(sql`
      SELECT ${sql.raw(USER_ACTIVITY_COLUMNS)}, ${STREAM_NOT_SEALED} AS stream_not_sealed
      FROM user_activity
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND id = ${activityId}
    `)
    const row = result.rows[0]
    return row ? { activity: mapRowToActivity(row), streamSealed: !row.stream_not_sealed } : null
  },

  async deleteReactionForEmoji(
    db: Querier,
    params: { workspaceId: string; messageId: string; actorId: string; emoji: string }
  ): Promise<Activity[]> {
    const result = await db.query<ActivityRow>(sql`
      DELETE FROM user_activity
      WHERE workspace_id = ${params.workspaceId}
        AND message_id = ${params.messageId}
        AND activity_type = 'reaction'
        AND actor_id = ${params.actorId}
        AND emoji = ${params.emoji}
      RETURNING ${sql.raw(USER_ACTIVITY_COLUMNS)}
    `)
    return result.rows.map(mapRowToActivity)
  },
}
