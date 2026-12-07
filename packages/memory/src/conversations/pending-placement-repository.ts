import type { Querier } from "@threahq/backend-common"
import { sql, unfinishedQueueMessageSql } from "@threahq/backend-common"

export interface PlacementTurn {
  rootStreamId: string
  position: string
  /** An earlier message of the root stream still has an unfinished job. */
  waits: boolean
}

/**
 * The line of messages waiting for boundary extraction, one per root stream (a channel and its threads). A row holds
 * the line only while its queue message is unfinished, so a row whose job is gone, whatever removed it, never blocks.
 */
export const PendingPlacementRepository = {
  /**
   * Joins the line of the stream's root with the id its job will carry. False when the message already has a row: a
   * redelivered event keeps the original position, and that row's job was committed with it.
   */
  async enqueue(
    db: Querier,
    params: { workspaceId: string; streamId: string; messageId: string; queueMessageId: string }
  ): Promise<boolean> {
    const result = await db.query(sql`
      INSERT INTO boundary_pending_messages (workspace_id, root_stream_id, message_id, queue_message_id)
      SELECT s.workspace_id, COALESCE(s.root_stream_id, s.id), ${params.messageId}, ${params.queueMessageId}
      FROM streams s
      WHERE s.workspace_id = ${params.workspaceId} AND s.id = ${params.streamId}
      ON CONFLICT (workspace_id, message_id) DO NOTHING
    `)
    return (result.rowCount ?? 0) > 0
  },

  /**
   * This job's place in its root stream's line, or null when it holds none. The row must be this job's own: a message
   * enqueued again after its first job left the line has a row that belongs to the second job, and the first job's
   * retry must not remove it.
   *
   * The row ahead is read with a lock. A message leaving the line picks whom to wake before its departure commits, so
   * a message that joined in between was not picked and would still see the leaving row. The lock waits for that
   * commit and then finds the row gone, instead of sleeping the whole fallback behind it.
   */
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

  /**
   * Removes this message's row and every earlier row of its root stream, all of whose jobs had finished. Returns the
   * job of the message now first in the line, or null when none waits.
   */
  async leave(db: Querier, workspaceId: string, turn: PlacementTurn): Promise<string | null> {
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
