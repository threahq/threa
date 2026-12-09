import type { Querier } from "../../db"
import { sql } from "../../db"

export interface CompactionTarget {
  eventId: string
  sequence: bigint
}

export const SparseReadRepository = {
  async insertReads(
    db: Querier,
    params: { workspaceId: string; streamId: string; memberId: string; messageIds: string[] }
  ): Promise<void> {
    if (params.messageIds.length === 0) return
    await db.query(sql`
      INSERT INTO stream_member_message_reads (workspace_id, stream_id, member_id, message_id, event_id, sequence)
      SELECT ${params.workspaceId}, ${params.streamId}, ${params.memberId}, e.payload->>'messageId', e.id, e.sequence
      FROM unnest(${params.messageIds}::text[]) AS ids(message_id)
      JOIN stream_events e
        ON e.workspace_id = ${params.workspaceId}
       AND e.stream_id = ${params.streamId}
       AND e.event_type = 'message_created'
       AND e.payload->>'messageId' = ids.message_id
      ON CONFLICT (workspace_id, stream_id, member_id, message_id) DO NOTHING
    `)
  },

  async deleteReads(
    db: Querier,
    workspaceId: string,
    streamId: string,
    memberId: string,
    messageIds: string[]
  ): Promise<void> {
    if (messageIds.length === 0) return
    await db.query(sql`
      DELETE FROM stream_member_message_reads
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId} AND member_id = ${memberId}
        AND message_id = ANY(${messageIds}::text[])
    `)
  },

  async listOverlayIds(db: Querier, workspaceId: string, streamId: string, memberId: string): Promise<string[]> {
    const result = await db.query<{ message_id: string }>(sql`
      SELECT message_id FROM stream_member_message_reads
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId} AND member_id = ${memberId}
      ORDER BY sequence ASC
    `)
    return result.rows.map((r) => r.message_id)
  },

  async listOverlayIdsForMember(
    db: Querier,
    workspaceId: string,
    memberId: string,
    streamIds: string[]
  ): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>()
    if (streamIds.length === 0) return map
    const result = await db.query<{ stream_id: string; message_id: string }>(sql`
      SELECT stream_id, message_id FROM stream_member_message_reads
      WHERE workspace_id = ${workspaceId} AND member_id = ${memberId} AND stream_id = ANY(${streamIds}::text[])
      ORDER BY stream_id, sequence ASC
    `)
    for (const row of result.rows) {
      const list = map.get(row.stream_id)
      if (list) list.push(row.message_id)
      else map.set(row.stream_id, [row.message_id])
    }
    return map
  },

  async pruneAtOrBelow(
    db: Querier,
    workspaceId: string,
    streamId: string,
    memberId: string,
    sequence: bigint
  ): Promise<void> {
    await db.query(sql`
      DELETE FROM stream_member_message_reads
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId} AND member_id = ${memberId}
        AND sequence <= ${sequence.toString()}
    `)
  },

  async deleteAtOrAbove(
    db: Querier,
    workspaceId: string,
    streamId: string,
    memberId: string,
    sequence: bigint
  ): Promise<void> {
    await db.query(sql`
      DELETE FROM stream_member_message_reads
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId} AND member_id = ${memberId}
        AND sequence >= ${sequence.toString()}
    `)
  },

  async deleteAllForStreams(db: Querier, workspaceId: string, memberId: string, streamIds: string[]): Promise<void> {
    if (streamIds.length === 0) return
    await db.query(sql`
      DELETE FROM stream_member_message_reads
      WHERE workspace_id = ${workspaceId} AND member_id = ${memberId} AND stream_id = ANY(${streamIds}::text[])
    `)
  },

  async findCompactionTarget(
    db: Querier,
    workspaceId: string,
    streamId: string,
    memberId: string,
    watermarkSeq: bigint
  ): Promise<CompactionTarget | null> {
    const result = await db.query<{ event_id: string; sequence: string }>(sql`
      WITH bound AS (
        SELECT MAX(sequence) AS max_seq FROM stream_member_message_reads
        WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId} AND member_id = ${memberId}
      ),
      ordered AS (
        SELECT
          e.id AS event_id,
          e.sequence,
          -- Covered = individually read OR soft-deleted: a deleted message can
          -- never be read by anyone, so it must not hold the watermark down.
          (r.message_id IS NOT NULL OR m.deleted_at IS NOT NULL) AS covered
        FROM stream_events e
        LEFT JOIN stream_member_message_reads r
          ON r.workspace_id = ${workspaceId}
         AND r.stream_id = e.stream_id
         AND r.member_id = ${memberId}
         AND r.message_id = e.payload->>'messageId'
        LEFT JOIN messages m
          ON m.workspace_id = ${workspaceId}
         AND m.id = e.payload->>'messageId'
        WHERE e.workspace_id = ${workspaceId}
          AND e.stream_id = ${streamId}
          AND e.event_type = 'message_created'
          AND e.sequence > ${watermarkSeq.toString()}
          -- The target must itself be covered, so the run can never extend past
          -- the overlay's max sequence; bounding here keeps the window scan
          -- proportional to the conversation span, not the member's whole unread
          -- backlog (a never-read busy channel would otherwise scan every event).
          AND e.sequence <= (SELECT max_seq FROM bound)
      ),
      runs AS (
        SELECT event_id, sequence, bool_and(covered) OVER (ORDER BY sequence ASC) AS contiguous
        FROM ordered
      )
      SELECT event_id, sequence FROM runs
      WHERE contiguous
      ORDER BY sequence DESC
      LIMIT 1
    `)
    const row = result.rows[0]
    return row ? { eventId: row.event_id, sequence: BigInt(row.sequence) } : null
  },

  async findTrailingDeletedRunEnd(
    db: Querier,
    workspaceId: string,
    streamId: string,
    afterSeq: bigint
  ): Promise<CompactionTarget | null> {
    const result = await db.query<{ event_id: string; sequence: string }>(sql`
      WITH first_alive AS (
        SELECT MIN(e.sequence) AS seq
        FROM stream_events e
        LEFT JOIN messages m ON m.id = e.payload->>'messageId' AND m.workspace_id = ${workspaceId}
        WHERE e.workspace_id = ${workspaceId}
          AND e.stream_id = ${streamId}
          AND e.event_type = 'message_created'
          AND e.sequence > ${afterSeq.toString()}
          AND m.deleted_at IS NULL
      )
      SELECT e.id AS event_id, e.sequence
      FROM stream_events e
      WHERE e.workspace_id = ${workspaceId}
        AND e.stream_id = ${streamId}
        AND e.event_type = 'message_created'
        AND e.sequence > ${afterSeq.toString()}
        AND e.sequence < COALESCE((SELECT seq FROM first_alive), 9223372036854775807)
      ORDER BY e.sequence DESC
      LIMIT 1
    `)
    const row = result.rows[0]
    return row ? { eventId: row.event_id, sequence: BigInt(row.sequence) } : null
  },

  async countOverlay(db: Querier, workspaceId: string, streamId: string, memberId: string): Promise<number> {
    const result = await db.query<{ count: string }>(sql`
      SELECT COUNT(*)::text AS count FROM stream_member_message_reads
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId} AND member_id = ${memberId}
    `)
    return parseInt(result.rows[0].count, 10)
  },

  async rehomeReads(
    db: Querier,
    params: { workspaceId: string; sourceStreamId: string; destinationStreamId: string; messageIds: string[] }
  ): Promise<void> {
    if (params.messageIds.length === 0) return
    await db.query(sql`
      UPDATE stream_member_message_reads r
      SET stream_id = ${params.destinationStreamId}, event_id = e.id, sequence = e.sequence
      FROM stream_events e
      WHERE r.workspace_id = ${params.workspaceId}
        AND r.stream_id = ${params.sourceStreamId}
        AND r.message_id = ANY(${params.messageIds}::text[])
        AND e.workspace_id = ${params.workspaceId}
        AND e.stream_id = ${params.destinationStreamId}
        AND e.event_type = 'message_created'
        AND e.payload->>'messageId' = r.message_id
    `)
  },
}
