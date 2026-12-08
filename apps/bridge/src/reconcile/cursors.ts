import { sql, type Querier } from "@threahq/backend-common"

export interface ConversationCursor {
  channelId: string
  historyTs: string | null
  walkFloorTs: string | null
  walkLatestTs: string | null
  walkTopTs: string | null
  backfillDoneAt: Date | null
  version: number
}

interface ConversationCursorRow {
  channel_id: string
  history_ts: string | null
  walk_floor_ts: string | null
  walk_latest_ts: string | null
  walk_top_ts: string | null
  backfill_done_at: Date | null
  version: number
}

function mapRow(row: ConversationCursorRow): ConversationCursor {
  return {
    channelId: row.channel_id,
    historyTs: row.history_ts,
    walkFloorTs: row.walk_floor_ts,
    walkLatestTs: row.walk_latest_ts,
    walkTopTs: row.walk_top_ts,
    backfillDoneAt: row.backfill_done_at,
    version: row.version,
  }
}

/**
 * One row per conversation. Every write is a compare-and-set on `version`, so a walk that lost a race to another
 * (a second job, a redeploy's overlap) stops instead of moving the cursor over pages it did not deliver.
 */
export const ConversationCursorRepository = {
  async ensure(db: Querier, tenantId: string, channelId: string): Promise<ConversationCursor> {
    await db.query(sql`
      INSERT INTO slack_conversation_cursors (tenant_id, channel_id) VALUES (${tenantId}, ${channelId})
      ON CONFLICT (tenant_id, channel_id) DO NOTHING
    `)
    const result = await db.query<ConversationCursorRow>(sql`
      SELECT channel_id, history_ts, walk_floor_ts, walk_latest_ts, walk_top_ts, backfill_done_at, version
      FROM slack_conversation_cursors
      WHERE tenant_id = ${tenantId} AND channel_id = ${channelId}
    `)
    return mapRow(result.rows[0]!)
  },

  /** Records an acknowledged page of the walk in progress; null when another writer moved the cursor first. */
  async advanceWalk(
    db: Querier,
    params: {
      tenantId: string
      channelId: string
      expectedVersion: number
      walkFloorTs: string
      walkLatestTs: string
      walkTopTs: string
    }
  ): Promise<ConversationCursor | null> {
    const result = await db.query<ConversationCursorRow>(sql`
      UPDATE slack_conversation_cursors SET
        walk_floor_ts = ${params.walkFloorTs},
        walk_latest_ts = ${params.walkLatestTs},
        walk_top_ts = ${params.walkTopTs},
        version = version + 1,
        updated_at = NOW()
      WHERE tenant_id = ${params.tenantId} AND channel_id = ${params.channelId} AND version = ${params.expectedVersion}
      RETURNING channel_id, history_ts, walk_floor_ts, walk_latest_ts, walk_top_ts, backfill_done_at, version
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  /** Ends the walk: `historyTs` becomes the high-water mark; the first finished walk also ends the backfill. */
  async finishWalk(
    db: Querier,
    params: { tenantId: string; channelId: string; expectedVersion: number; historyTs: string | null }
  ): Promise<ConversationCursor | null> {
    const result = await db.query<ConversationCursorRow>(sql`
      UPDATE slack_conversation_cursors SET
        history_ts = ${params.historyTs},
        walk_floor_ts = NULL,
        walk_latest_ts = NULL,
        walk_top_ts = NULL,
        backfill_done_at = COALESCE(backfill_done_at, NOW()),
        version = version + 1,
        updated_at = NOW()
      WHERE tenant_id = ${params.tenantId} AND channel_id = ${params.channelId} AND version = ${params.expectedVersion}
      RETURNING channel_id, history_ts, walk_floor_ts, walk_latest_ts, walk_top_ts, backfill_done_at, version
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },
}

/** The newest reply memory acknowledged per thread. Moves forward only, so concurrent writers cannot pull it back. */
export const ThreadCursorRepository = {
  async findMany(db: Querier, tenantId: string, channelId: string, threadTs: string[]): Promise<Map<string, string>> {
    if (threadTs.length === 0) return new Map()
    const result = await db.query<{ thread_ts: string; latest_reply_ts: string }>(sql`
      SELECT thread_ts, latest_reply_ts FROM slack_thread_cursors
      WHERE tenant_id = ${tenantId} AND channel_id = ${channelId} AND thread_ts = ANY(${threadTs}::text[])
    `)
    return new Map(result.rows.map((row) => [row.thread_ts, row.latest_reply_ts]))
  },

  /** Threads of the conversation with a reply acknowledged after `sinceTs`. */
  async listRepliedSince(
    db: Querier,
    tenantId: string,
    channelId: string,
    sinceTs: string
  ): Promise<Map<string, string>> {
    const result = await db.query<{ thread_ts: string; latest_reply_ts: string }>(sql`
      SELECT thread_ts, latest_reply_ts FROM slack_thread_cursors
      WHERE tenant_id = ${tenantId} AND channel_id = ${channelId} AND latest_reply_ts::numeric > ${sinceTs}::numeric
      ORDER BY thread_ts
    `)
    return new Map(result.rows.map((row) => [row.thread_ts, row.latest_reply_ts]))
  },

  async advance(
    db: Querier,
    params: { tenantId: string; channelId: string; threadTs: string; latestReplyTs: string }
  ): Promise<void> {
    await db.query(sql`
      INSERT INTO slack_thread_cursors (tenant_id, channel_id, thread_ts, latest_reply_ts)
      VALUES (${params.tenantId}, ${params.channelId}, ${params.threadTs}, ${params.latestReplyTs})
      ON CONFLICT (tenant_id, channel_id, thread_ts) DO UPDATE SET latest_reply_ts = EXCLUDED.latest_reply_ts
      WHERE slack_thread_cursors.latest_reply_ts::numeric < EXCLUDED.latest_reply_ts::numeric
    `)
  },
}
