import type { Querier } from "@threahq/backend-common"
import { sql, unfinishedQueueMessageSql } from "@threahq/backend-common"

export interface PlacementTurn {
  rootStreamId: string
  position: string
  waits: boolean
}

export const PendingPlacementRepository = {
  async enqueue(
    db: Querier,
    params: { workspaceId: string; streamId: string; messageId: string; queueMessageId: string }
  ): Promise<"joined" | "already_in_line" | "stream_missing"> {
    const result = await db.query<{ stream_found: boolean; joined: boolean }>(sql`
      WITH stream AS (
        SELECT s.workspace_id, CASE WHEN s.root_stream_id IS NULL THEN s.id ELSE s.root_stream_id END AS root_stream_id
        FROM streams s
        WHERE s.workspace_id = ${params.workspaceId} AND s.id = ${params.streamId}
      ),
      joined AS (
        INSERT INTO boundary_pending_messages (workspace_id, root_stream_id, message_id, queue_message_id)
        SELECT stream.workspace_id, stream.root_stream_id, ${params.messageId}, ${params.queueMessageId}
        FROM stream
        ON CONFLICT (workspace_id, message_id) DO NOTHING
        RETURNING 1
      )
      SELECT EXISTS (SELECT 1 FROM stream) AS stream_found, EXISTS (SELECT 1 FROM joined) AS joined
    `)
    const row = result.rows[0]!
    if (!row.stream_found) return "stream_missing"
    return row.joined ? "joined" : "already_in_line"
  },

  async findTurn(
    db: Querier,
    params: { workspaceId: string; messageId: string; queueMessageId: string }
  ): Promise<PlacementTurn | null> {
    const result = await db.query<{ root_stream_id: string; position: string; waits: boolean }>(sql`
      SELECT mine.root_stream_id, mine.position, ahead.message_id IS NOT NULL AS waits
      FROM boundary_pending_messages mine
      LEFT JOIN LATERAL (
        SELECT earlier.message_id
        FROM boundary_pending_messages earlier
        JOIN queue_messages q ON q.id = earlier.queue_message_id AND q.workspace_id = earlier.workspace_id
        WHERE earlier.workspace_id = mine.workspace_id
          AND earlier.root_stream_id = mine.root_stream_id
          AND earlier.position < mine.position
          AND ${unfinishedQueueMessageSql("q")}
        LIMIT 1
        FOR SHARE OF earlier
      ) ahead ON true
      WHERE mine.workspace_id = ${params.workspaceId}
        AND mine.message_id = ${params.messageId}
        AND mine.queue_message_id = ${params.queueMessageId}
    `)
    const row = result.rows[0]
    return row ? { rootStreamId: row.root_stream_id, position: row.position, waits: row.waits } : null
  },

  async leave(db: Querier, workspaceId: string, turn: PlacementTurn): Promise<string | null> {
    await db.query(sql`
      SELECT 1 FROM boundary_pending_messages
      WHERE workspace_id = ${workspaceId}
        AND root_stream_id = ${turn.rootStreamId}
        AND position <= ${turn.position}
      FOR UPDATE
    `)
    const result = await db.query<{ queue_message_id: string }>(sql`
      WITH gone AS (
        DELETE FROM boundary_pending_messages
        WHERE workspace_id = ${workspaceId}
          AND root_stream_id = ${turn.rootStreamId}
          AND position <= ${turn.position}
      )
      SELECT next.queue_message_id
      FROM boundary_pending_messages next
      JOIN queue_messages q ON q.id = next.queue_message_id AND q.workspace_id = next.workspace_id
      WHERE next.workspace_id = ${workspaceId}
        AND next.root_stream_id = ${turn.rootStreamId}
        AND next.position > ${turn.position}
        AND ${unfinishedQueueMessageSql("q")}
      ORDER BY next.position
      LIMIT 1
    `)
    return result.rows[0]?.queue_message_id ?? null
  },
}
