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
   * Joins the line of the stream's root with the id its job will carry. `already_in_line` when the message already has
   * a row: a redelivered event keeps the original position, and that row's job was committed with it.
   * `stream_missing` when the stream row is gone, so there is no line to join.
   */
  async enqueue(
    db: Querier,
    params: { workspaceId: string; streamId: string; messageId: string; queueMessageId: string }
  ): Promise<"joined" | "already_in_line" | "stream_missing"> {
    const result = await db.query<{ stream_found: boolean; joined: boolean }>(sql`
      WITH stream AS (
        SELECT s.workspace_id, COALESCE(s.root_stream_id, s.id) AS root_stream_id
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

  /**
   * This job's place in its root stream's line, or null when it holds none. The row must be this job's own: a message
   * enqueued again after its first job left the line has a row that belongs to the second job, and the first job's
   * retry must not remove it.
   *
   * The row ahead is read with a lock, and `leave` locks its rows before it picks whom to wake. A check that got its
   * lock first belongs to a message already committed to the line, so the pick sees it. A check that came second waits
   * for the departure to commit and finds the row gone. Without the pair a message joining mid-departure is neither
   * picked nor let through, and sleeps the whole fallback with its channel behind it.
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
   * job of the message now first in the line, or null when none waits. Runs in the caller's transaction: the rows are
   * locked in a statement of their own, so the statement that picks the next message reads the line as it stands
   * after every turn check that saw them.
   */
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
