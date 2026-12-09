import type { Querier } from "../../db"
import { sql } from "../../db"

interface StreamReadStateRow {
  workspace_id: string
  stream_id: string
  user_id: string
  last_read_event_id: string | null
  last_read_at: Date | null
  updated_at: Date
  inbox_held: boolean
  inbox_floor_event_id: string | null
}

export interface StreamReadState {
  workspaceId: string
  streamId: string
  userId: string
  lastReadEventId: string | null
  lastReadAt: Date | null
  updatedAt: Date
  inboxHeld: boolean
  inboxFloorEventId: string | null
}

function mapRowToReadState(row: StreamReadStateRow): StreamReadState {
  return {
    workspaceId: row.workspace_id,
    streamId: row.stream_id,
    userId: row.user_id,
    lastReadEventId: row.last_read_event_id,
    lastReadAt: row.last_read_at,
    updatedAt: row.updated_at,
    inboxHeld: row.inbox_held,
    inboxFloorEventId: row.inbox_floor_event_id,
  }
}

const SELECT_FIELDS =
  "workspace_id, stream_id, user_id, last_read_event_id, last_read_at, updated_at, inbox_held, inbox_floor_event_id"

export const ReadStateRepository = {
  async advance(
    db: Querier,
    workspaceId: string,
    streamId: string,
    userId: string,
    eventId: string,
    opts: { holdInInbox: boolean }
  ): Promise<{ state: StreamReadState | null; held: boolean }> {
    if (opts.holdInInbox) await ReadStateRepository.ensureForUpdate(db, workspaceId, streamId, userId)
    const result = await db.query<StreamReadStateRow & { hold: boolean }>(
      `
      WITH prior AS (
        SELECT last_read_event_id
        FROM stream_read_state
        WHERE workspace_id = $1 AND stream_id = $2 AND user_id = $3
      ),
      should_hold AS (
        SELECT $5::boolean AND EXISTS (
          SELECT 1 FROM stream_events e
          LEFT JOIN messages m ON m.id = e.payload->>'messageId' AND m.workspace_id = $1
          WHERE e.workspace_id = $1
            AND e.stream_id = $2
            AND e.event_type = 'message_created'
            AND e.actor_id IS DISTINCT FROM $3
            AND m.deleted_at IS NULL
            AND e.sequence > COALESCE(
              (SELECT cur_ev.sequence FROM stream_events cur_ev
                 WHERE cur_ev.workspace_id = $1 AND cur_ev.id = (SELECT last_read_event_id FROM prior)),
              0
            )
            AND e.sequence <= (
              SELECT new_ev.sequence FROM stream_events new_ev WHERE new_ev.workspace_id = $1 AND new_ev.id = $4
            )
        ) AS hold
      ),
      upserted AS (
        INSERT INTO stream_read_state (workspace_id, stream_id, user_id, last_read_event_id, last_read_at, updated_at, inbox_held)
        SELECT s.workspace_id, $2, $3, $4, NOW(), NOW(), COALESCE((SELECT hold FROM should_hold), false)
        FROM streams s
        WHERE s.workspace_id = $1 AND s.id = $2
        ON CONFLICT (workspace_id, stream_id, user_id) DO UPDATE
        SET last_read_event_id = EXCLUDED.last_read_event_id,
            last_read_at = EXCLUDED.last_read_at,
            updated_at = EXCLUDED.updated_at,
            inbox_held = CASE WHEN (SELECT hold FROM should_hold) THEN true ELSE stream_read_state.inbox_held END,
            inbox_floor_event_id = CASE
              WHEN stream_read_state.inbox_held THEN stream_read_state.inbox_floor_event_id
              WHEN (SELECT hold FROM should_hold) THEN stream_read_state.last_read_event_id
              ELSE NULL
            END
        WHERE COALESCE(
            (
              SELECT new_ev.sequence FROM stream_events new_ev
              WHERE new_ev.workspace_id = $1 AND new_ev.id = EXCLUDED.last_read_event_id
            ),
            0
          ) > COALESCE(
            (
              SELECT cur_ev.sequence FROM stream_events cur_ev
              WHERE cur_ev.workspace_id = $1 AND cur_ev.id = stream_read_state.last_read_event_id
            ),
            0
          )
        RETURNING ${SELECT_FIELDS}
      )
      SELECT upserted.*, COALESCE((SELECT hold FROM should_hold), false) AS hold
      FROM upserted
      `,
      [workspaceId, streamId, userId, eventId, opts.holdInInbox]
    )
    if (!result.rows[0]) {
      return { state: await ReadStateRepository.get(db, workspaceId, streamId, userId), held: false }
    }
    const row = result.rows[0]
    return { state: mapRowToReadState(row), held: row.hold }
  },

  async set(
    db: Querier,
    workspaceId: string,
    streamId: string,
    userId: string,
    eventId: string | null
  ): Promise<StreamReadState | null> {
    const result = await db.query<StreamReadStateRow>(
      `
      INSERT INTO stream_read_state (workspace_id, stream_id, user_id, last_read_event_id, last_read_at, updated_at)
      SELECT s.workspace_id, $2, $3, $4, NOW(), NOW()
      FROM streams s
      WHERE s.workspace_id = $1 AND s.id = $2
      ON CONFLICT (workspace_id, stream_id, user_id) DO UPDATE
      SET last_read_event_id = EXCLUDED.last_read_event_id,
          last_read_at = EXCLUDED.last_read_at,
          updated_at = EXCLUDED.updated_at
      RETURNING ${SELECT_FIELDS}
      `,
      [workspaceId, streamId, userId, eventId]
    )
    return result.rows[0] ? mapRowToReadState(result.rows[0]) : null
  },

  async batchAdvance(
    db: Querier,
    workspaceId: string,
    userId: string,
    updates: Map<string, string>
  ): Promise<{ states: StreamReadState[] }> {
    if (updates.size === 0) return { states: [] }

    const streamIds = Array.from(updates.keys())
    const eventIds = Array.from(updates.values())

    await db.query(
      `
      WITH input AS (
        SELECT unnest($2::text[]) AS stream_id, unnest($3::text[]) AS event_id
      )
      INSERT INTO stream_read_state (workspace_id, stream_id, user_id, last_read_event_id, last_read_at, updated_at)
      SELECT s.workspace_id, i.stream_id, $4, i.event_id, NOW(), NOW()
      FROM input i
      JOIN streams s ON s.id = i.stream_id AND s.workspace_id = $1
      ON CONFLICT (workspace_id, stream_id, user_id) DO UPDATE
      SET last_read_event_id = EXCLUDED.last_read_event_id,
          last_read_at = EXCLUDED.last_read_at,
          updated_at = EXCLUDED.updated_at
      WHERE COALESCE(
          (
            SELECT new_ev.sequence FROM stream_events new_ev
            WHERE new_ev.workspace_id = $1 AND new_ev.id = EXCLUDED.last_read_event_id
          ),
          0
        ) > COALESCE(
          (
            SELECT cur_ev.sequence FROM stream_events cur_ev
            WHERE cur_ev.workspace_id = $1 AND cur_ev.id = stream_read_state.last_read_event_id
          ),
          0
        )
      `,
      [workspaceId, streamIds, eventIds, userId]
    )
    const states = await ReadStateRepository.getBatch(db, workspaceId, userId, streamIds)
    return { states }
  },

  async ensureBatchForUpdate(db: Querier, workspaceId: string, userId: string, streamIds: string[]): Promise<void> {
    if (streamIds.length === 0) return
    await db.query(sql`
      INSERT INTO stream_read_state (workspace_id, stream_id, user_id, last_read_event_id, last_read_at, updated_at)
      SELECT s.workspace_id, s.id, ${userId}, NULL, NULL, NOW()
      FROM streams s
      WHERE s.workspace_id = ${workspaceId} AND s.id = ANY(${streamIds})
      ORDER BY s.id
      ON CONFLICT (workspace_id, stream_id, user_id) DO NOTHING
    `)
    await db.query(sql`
      SELECT stream_id
      FROM stream_read_state
      WHERE workspace_id = ${workspaceId} AND user_id = ${userId} AND stream_id = ANY(${streamIds})
      ORDER BY stream_id
      FOR UPDATE
    `)
  },

  async clearInboxHeld(db: Querier, workspaceId: string, userId: string, streamIds: string[]): Promise<string[]> {
    if (streamIds.length === 0) return []
    const result = await db.query<{ stream_id: string }>(sql`
      UPDATE stream_read_state
      SET inbox_held = false, inbox_floor_event_id = NULL, updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND user_id = ${userId} AND stream_id = ANY(${streamIds}) AND inbox_held
      RETURNING stream_id
    `)
    return result.rows.map((r) => r.stream_id)
  },

  async listInboxHeldStreamIds(db: Querier, workspaceId: string, userId: string): Promise<string[]> {
    const result = await db.query<{ stream_id: string }>(sql`
      SELECT stream_id
      FROM stream_read_state
      WHERE workspace_id = ${workspaceId} AND user_id = ${userId} AND inbox_held
    `)
    return result.rows.map((r) => r.stream_id)
  },

  async listInboxArrivals(
    db: Querier,
    workspaceId: string,
    userId: string,
    streamIds: string[]
  ): Promise<Record<string, Date>> {
    if (streamIds.length === 0) return {}
    const result = await db.query<{ stream_id: string; arrived_at: Date }>(sql`
      WITH candidates AS (
        SELECT unnest(${streamIds}::text[]) AS stream_id
      ),
      state AS (
        SELECT c.stream_id, rs.inbox_held, rs.inbox_floor_event_id, rs.last_read_event_id
        FROM candidates c
        LEFT JOIN stream_read_state rs
          ON rs.stream_id = c.stream_id AND rs.user_id = ${userId} AND rs.workspace_id = ${workspaceId}
      ),
      floor_seq AS (
        SELECT s.stream_id,
          COALESCE(
            (SELECT e.sequence FROM stream_events e
               WHERE e.workspace_id = ${workspaceId}
                 AND e.id = CASE WHEN s.inbox_held THEN s.inbox_floor_event_id ELSE s.last_read_event_id END
                 AND e.stream_id = s.stream_id),
            0
          ) AS floor_sequence
        FROM state s
      )
      SELECT fs.stream_id, arrival.created_at AS arrived_at
      FROM floor_seq fs
      JOIN LATERAL (
        SELECT e.created_at
        FROM stream_events e
        LEFT JOIN messages m ON m.id = e.payload->>'messageId' AND m.workspace_id = ${workspaceId}
        WHERE e.workspace_id = ${workspaceId}
          AND e.stream_id = fs.stream_id
          AND e.event_type = 'message_created'
          AND e.actor_id IS DISTINCT FROM ${userId}
          AND e.sequence > fs.floor_sequence
          AND m.deleted_at IS NULL
        ORDER BY e.sequence ASC
        LIMIT 1
      ) arrival ON true
    `)
    const arrivals: Record<string, Date> = {}
    for (const row of result.rows) arrivals[row.stream_id] = row.arrived_at
    return arrivals
  },

  async setForUsers(
    db: Querier,
    workspaceId: string,
    streamId: string,
    userIds: string[],
    eventId: string
  ): Promise<void> {
    if (userIds.length === 0) return

    await db.query(
      `
      INSERT INTO stream_read_state (workspace_id, stream_id, user_id, last_read_event_id, last_read_at, updated_at)
      SELECT s.workspace_id, $2, u.user_id, $3, NOW(), NOW()
      FROM streams s, unnest($4::text[]) AS u(user_id)
      WHERE s.workspace_id = $1 AND s.id = $2
      ON CONFLICT (workspace_id, stream_id, user_id) DO UPDATE
      SET last_read_event_id = EXCLUDED.last_read_event_id,
          last_read_at = EXCLUDED.last_read_at,
          updated_at = EXCLUDED.updated_at
      `,
      [workspaceId, streamId, eventId, userIds]
    )
  },

  async repointForMovedEvents(
    db: Querier,
    workspaceId: string,
    sourceStreamId: string,
    movedEvents: Array<{ eventId: string; sequence: bigint }>
  ): Promise<void> {
    if (movedEvents.length === 0) return
    const eventIds = movedEvents.map((e) => e.eventId)
    const sequences = movedEvents.map((e) => e.sequence.toString())
    await db.query(
      `
      WITH moved AS (
        SELECT unnest($3::text[]) AS event_id, unnest($4::bigint[]) AS src_seq
      ),
      repoint AS (
        SELECT rs.user_id,
          (SELECT e.id FROM stream_events e
             WHERE e.workspace_id = $1 AND e.stream_id = $2 AND e.sequence < moved.src_seq
             ORDER BY e.sequence DESC LIMIT 1) AS new_event_id
        FROM stream_read_state rs
        JOIN moved ON moved.event_id = rs.last_read_event_id
        WHERE rs.workspace_id = $1 AND rs.stream_id = $2
      )
      UPDATE stream_read_state rs
      SET last_read_event_id = repoint.new_event_id, updated_at = NOW()
      FROM repoint
      WHERE rs.workspace_id = $1 AND rs.stream_id = $2 AND rs.user_id = repoint.user_id
      `,
      [workspaceId, sourceStreamId, eventIds, sequences]
    )
    await db.query(
      `
      WITH moved AS (
        SELECT unnest($3::text[]) AS event_id, unnest($4::bigint[]) AS src_seq
      ),
      repoint AS (
        SELECT rs.user_id,
          (SELECT e.id FROM stream_events e
             WHERE e.workspace_id = $1 AND e.stream_id = $2 AND e.sequence < moved.src_seq
             ORDER BY e.sequence DESC LIMIT 1) AS new_event_id
        FROM stream_read_state rs
        JOIN moved ON moved.event_id = rs.inbox_floor_event_id
        WHERE rs.workspace_id = $1 AND rs.stream_id = $2
      )
      UPDATE stream_read_state rs
      SET inbox_floor_event_id = repoint.new_event_id, updated_at = NOW()
      FROM repoint
      WHERE rs.workspace_id = $1 AND rs.stream_id = $2 AND rs.user_id = repoint.user_id
      `,
      [workspaceId, sourceStreamId, eventIds, sequences]
    )
  },

  async ensureForUpdate(
    db: Querier,
    workspaceId: string,
    streamId: string,
    userId: string
  ): Promise<StreamReadState | null> {
    await db.query(
      `
      INSERT INTO stream_read_state (workspace_id, stream_id, user_id, last_read_event_id, last_read_at, updated_at)
      SELECT s.workspace_id, $2, $3, NULL, NULL, NOW()
      FROM streams s
      WHERE s.workspace_id = $1 AND s.id = $2
      ON CONFLICT (workspace_id, stream_id, user_id) DO NOTHING
      `,
      [workspaceId, streamId, userId]
    )
    const result = await db.query<StreamReadStateRow>(
      `
      SELECT ${SELECT_FIELDS}
      FROM stream_read_state
      WHERE workspace_id = $1 AND stream_id = $2 AND user_id = $3
      FOR UPDATE
      `,
      [workspaceId, streamId, userId]
    )
    return result.rows[0] ? mapRowToReadState(result.rows[0]) : null
  },

  async get(db: Querier, workspaceId: string, streamId: string, userId: string): Promise<StreamReadState | null> {
    const result = await db.query<StreamReadStateRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM stream_read_state
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId} AND user_id = ${userId}
    `)
    return result.rows[0] ? mapRowToReadState(result.rows[0]) : null
  },

  async getBatch(db: Querier, workspaceId: string, userId: string, streamIds: string[]): Promise<StreamReadState[]> {
    if (streamIds.length === 0) return []
    const result = await db.query<StreamReadStateRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM stream_read_state
      WHERE workspace_id = ${workspaceId} AND user_id = ${userId} AND stream_id = ANY(${streamIds})
    `)
    return result.rows.map(mapRowToReadState)
  },

  async listForUser(db: Querier, workspaceId: string, userId: string): Promise<StreamReadState[]> {
    const result = await db.query<StreamReadStateRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM stream_read_state
      WHERE workspace_id = ${workspaceId} AND user_id = ${userId}
    `)
    return result.rows.map(mapRowToReadState)
  },

  async deleteForWorkspace(db: Querier, workspaceId: string): Promise<void> {
    await db.query(sql`
      DELETE FROM stream_read_state WHERE workspace_id = ${workspaceId}
    `)
  },

  async deleteForUser(db: Querier, workspaceId: string, userId: string): Promise<void> {
    await db.query(sql`
      DELETE FROM stream_read_state WHERE workspace_id = ${workspaceId} AND user_id = ${userId}
    `)
  },
}
