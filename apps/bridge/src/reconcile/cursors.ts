import { sql, type Querier } from "@threahq/backend-common"

export interface ConversationCursor {
  channelId: string
  historyTs: string | null
  backfillDoneAt: Date | null
  /** When a walk over the whole backfill window last finished. */
  deepWalkedAt: Date | null
  version: number
}

interface ConversationCursorRow {
  channel_id: string
  history_ts: string | null
  backfill_done_at: Date | null
  deep_walked_at: Date | null
  version: number
}

function mapRow(row: ConversationCursorRow): ConversationCursor {
  return {
    channelId: row.channel_id,
    historyTs: row.history_ts,
    backfillDoneAt: row.backfill_done_at,
    deepWalkedAt: row.deep_walked_at,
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
      SELECT channel_id, history_ts, backfill_done_at, deep_walked_at, version
      FROM slack_conversation_cursors
      WHERE tenant_id = ${tenantId} AND channel_id = ${channelId}
    `)
    return mapRow(result.rows[0]!)
  },

  /**
   * Records an acknowledged page: `historyTs` becomes the high-water mark, and a walk's last page also ends the
   * backfill and, for a walk over the whole backfill window, records it as the last deep walk. Null when another writer
   * moved the cursor first.
   */
  async advance(
    db: Querier,
    params: {
      tenantId: string
      channelId: string
      expectedVersion: number
      historyTs: string | null
      walkFinished: boolean
      deep: boolean
    }
  ): Promise<ConversationCursor | null> {
    const result = await db.query<ConversationCursorRow>(sql`
      UPDATE slack_conversation_cursors SET
        history_ts = ${params.historyTs},
        backfill_done_at = CASE WHEN ${params.walkFinished}::boolean THEN COALESCE(backfill_done_at, NOW())
                                ELSE backfill_done_at END,
        deep_walked_at = CASE WHEN ${params.walkFinished}::boolean AND ${params.deep}::boolean THEN NOW()
                              ELSE deep_walked_at END,
        version = version + 1,
        updated_at = NOW()
      WHERE tenant_id = ${params.tenantId} AND channel_id = ${params.channelId} AND version = ${params.expectedVersion}
      RETURNING channel_id, history_ts, backfill_done_at, deep_walked_at, version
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

  async remove(db: Querier, tenantId: string, channelId: string, threadTs: string): Promise<void> {
    await db.query(sql`
      DELETE FROM slack_thread_cursors
      WHERE tenant_id = ${tenantId} AND channel_id = ${channelId} AND thread_ts = ${threadTs}
    `)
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
