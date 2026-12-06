import type { Querier } from "@threahq/backend-common"
import { sql, unfinishedQueueMessageSql } from "@threahq/backend-common"

export interface PlacementTurn {
  rootStreamId: string
  position: string
  ahead: number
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
   * How many earlier messages of the same root stream still have an unfinished job, or null when this job holds no
   * place in a line. The row must be this job's own: a message enqueued again after its first job left the line has a
   * row that belongs to the second job, and the first job's retry must not remove it.
   */
  async findTurn(
    db: Querier,
    params: { workspaceId: string; messageId: string; queueMessageId: string }
  ): Promise<PlacementTurn | null> {
    const result = await db.query<{ root_stream_id: string; position: string; ahead: number }>(sql`
      SELECT
        mine.root_stream_id,
        mine.position,
        (
          SELECT COUNT(*)
          FROM boundary_pending_messages ahead
          JOIN queue_messages q ON q.id = ahead.queue_message_id AND q.workspace_id = ahead.workspace_id
          WHERE ahead.workspace_id = mine.workspace_id
            AND ahead.root_stream_id = mine.root_stream_id
            AND ahead.position < mine.position
            AND ${unfinishedQueueMessageSql("q")}
        )::int AS ahead
      FROM boundary_pending_messages mine
      WHERE mine.workspace_id = ${params.workspaceId}
        AND mine.message_id = ${params.messageId}
        AND mine.queue_message_id = ${params.queueMessageId}
    `)
    const row = result.rows[0]
    return row ? { rootStreamId: row.root_stream_id, position: row.position, ahead: row.ahead } : null
  },

  /** Removes this message's row and every earlier row of its root stream, all of whose jobs had finished. */
  async leave(db: Querier, workspaceId: string, turn: PlacementTurn): Promise<void> {
    await db.query(sql`
      DELETE FROM boundary_pending_messages
      WHERE workspace_id = ${workspaceId}
        AND root_stream_id = ${turn.rootStreamId}
        AND position <= ${turn.position}
    `)
  },
}
