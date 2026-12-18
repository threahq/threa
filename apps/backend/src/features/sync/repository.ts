import type { PoolClient } from "pg"
import { sql, composeSql, type Querier } from "../../db"
import { rootReadableConditionSql, rootReadableWithoutMembershipSql } from "../streams"

export interface SyncLogEntryInput {
  outboxEventId: bigint
  eventType: string
  groups: string[]
  payload: unknown
}

export interface LoggedEntry {
  syncId: bigint
  groups: string[]
}

export interface SyncLogEntry {
  syncId: bigint
  eventType: string
  payload: unknown
  createdAt: Date
}

interface SyncLogEntryRow {
  sync_id: string
  event_type: string
  payload: unknown
  created_at: Date
}

function mapRowToEntry(row: SyncLogEntryRow): SyncLogEntry {
  return {
    syncId: BigInt(row.sync_id),
    eventType: row.event_type,
    payload: row.payload,
    createdAt: row.created_at,
  }
}

export const SyncLogRepository = {
  async appendForWorkspace(
    client: PoolClient,
    workspaceId: string,
    entries: SyncLogEntryInput[]
  ): Promise<Map<bigint, LoggedEntry>> {
    if (entries.length === 0) {
      return new Map()
    }

    const lockResult = await client.query<{ next_sequence: string }>(sql`
      INSERT INTO workspace_sync_sequences (workspace_id, next_sequence)
      VALUES (${workspaceId}, 1)
      ON CONFLICT (workspace_id) DO UPDATE
        SET next_sequence = workspace_sync_sequences.next_sequence
      RETURNING next_sequence
    `)
    const start = BigInt(lockResult.rows[0].next_sequence)

    const outboxEventIds = entries.map((e) => e.outboxEventId.toString())
    const existingResult = await client.query<{ outbox_event_id: string; sync_id: string; groups: string[] }>(sql`
      SELECT outbox_event_id, sync_id, groups
      FROM sync_log
      WHERE workspace_id = ${workspaceId}
        AND outbox_event_id = ANY(${outboxEventIds}::bigint[])
    `)

    const assigned = new Map<bigint, LoggedEntry>()
    for (const row of existingResult.rows) {
      assigned.set(BigInt(row.outbox_event_id), { syncId: BigInt(row.sync_id), groups: row.groups })
    }

    const missing = entries.filter((e) => !assigned.has(e.outboxEventId))

    if (missing.length > 0) {
      const rows = missing.map((e, i) => {
        const syncId = start + BigInt(i)
        assigned.set(e.outboxEventId, { syncId, groups: e.groups })
        return {
          sync_id: syncId.toString(),
          outbox_event_id: e.outboxEventId.toString(),
          event_type: e.eventType,
          groups: e.groups,
          payload: e.payload,
        }
      })

      await client.query(sql`
        INSERT INTO sync_log (workspace_id, sync_id, outbox_event_id, event_type, groups, payload)
        SELECT ${workspaceId}, r.sync_id::bigint, r.outbox_event_id::bigint, r.event_type,
               ARRAY(SELECT g FROM jsonb_array_elements_text(r.groups) AS g),
               r.payload
        FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
          AS r(sync_id text, outbox_event_id text, event_type text, groups jsonb, payload jsonb)
      `)

      await client.query(sql`
        UPDATE workspace_sync_sequences
        SET next_sequence = ${(start + BigInt(missing.length)).toString()}
        WHERE workspace_id = ${workspaceId}
      `)
    }

    return assigned
  },

  async listEntriesForUser(
    db: Querier,
    params: { workspaceId: string; userId: string; permissionGroups: string[]; after: bigint; limit: number }
  ): Promise<SyncLogEntry[]> {
    const { workspaceId, userId, permissionGroups, after, limit } = params
    const result = await db.query<SyncLogEntryRow>(composeSql`
      WITH join_bounds AS (
        SELECT DISTINCT ON (payload->>'streamId') payload->>'streamId' AS stream_id, sync_id AS join_sync_id
        FROM sync_log
        WHERE workspace_id = ${workspaceId}
          AND event_type = 'stream:member_added'
          AND groups @> ARRAY['user:' || ${userId}]
        ORDER BY payload->>'streamId', sync_id DESC
      ),
      -- MATERIALIZED is load-bearing: inlined, the planner re-runs this access
      -- resolution (a streams scan) once per walked log row.
      visible_streams AS MATERIALIZED (
        -- Direct memberships: every stream the user actually joined, bounded by
        -- its own join position. Covers thread rows created by message-move
        -- (event-service inserts stream_members on the destination thread),
        -- whose access is direct, not inherited.
        SELECT sm.stream_id, COALESCE(jb.join_sync_id, 0) AS bound
        FROM stream_members sm
        LEFT JOIN join_bounds jb ON jb.stream_id = sm.stream_id
        WHERE sm.workspace_id = ${workspaceId} AND sm.member_id = ${userId}
        UNION ALL
        -- Inherited access: any stream whose EFFECTIVE ROOT is readable —
        -- readable without membership, or one the user is a member of. The
        -- readable test is shared verbatim with streamAccessPredicateSql
        -- (rootReadableConditionSql), so the without-membership leg cannot
        -- drift out of one and not the other. A root readable without
        -- membership carries bound 0 (its whole history is readable); any
        -- other root the user joined inherits the root's join position, so
        -- threads never replay pre-join history.
        SELECT s.id,
               CASE WHEN ${rootReadableWithoutMembershipSql(workspaceId, userId, "root")} THEN 0
                    ELSE COALESCE(jb.join_sync_id, 0) END AS bound
        FROM streams s
        JOIN streams root ON root.id = CASE WHEN s.root_stream_id IS NULL THEN s.id ELSE s.root_stream_id END AND root.workspace_id = s.workspace_id
        LEFT JOIN join_bounds jb ON jb.stream_id = root.id
        WHERE s.workspace_id = ${workspaceId}
          AND ${rootReadableConditionSql(workspaceId, userId, "root")}
      )
      SELECT l.sync_id, l.event_type, l.payload, l.created_at
      FROM sync_log l
      WHERE l.workspace_id = ${workspaceId}
        AND l.sync_id > ${after.toString()}
        AND (
          l.groups && (ARRAY['workspace', 'user:' || ${userId}]::text[] || ${permissionGroups}::text[])
          OR EXISTS (
            SELECT 1
            FROM visible_streams vs
            WHERE l.groups @> ARRAY['stream:' || vs.stream_id]
              AND l.sync_id > vs.bound
          )
        )
      ORDER BY l.sync_id
      LIMIT ${limit}
    `)
    return result.rows.map(mapRowToEntry)
  },

  async getHeads(db: Querier, workspaceIds: string[]): Promise<Map<string, bigint>> {
    if (workspaceIds.length === 0) {
      return new Map()
    }
    const result = await db.query<{ workspace_id: string; head: string }>(sql`
      SELECT w.workspace_id, h.head
      FROM unnest(${workspaceIds}::text[]) AS w(workspace_id)
      CROSS JOIN LATERAL (
        SELECT MAX(sync_id) AS head FROM sync_log WHERE sync_log.workspace_id = w.workspace_id
      ) h
      WHERE h.head IS NOT NULL
    `)
    return new Map(result.rows.map((row) => [row.workspace_id, BigInt(row.head)]))
  },

  async getHeadAndRetainedFrom(db: Querier, workspaceId: string): Promise<{ head: bigint; retainedFrom: bigint }> {
    const result = await db.query<{ head: string; retained_from: string }>(sql`
      SELECT
        COALESCE((SELECT MAX(sync_id) FROM sync_log WHERE workspace_id = ${workspaceId}), 0) AS head,
        COALESCE((SELECT retained_from FROM sync_log_retention_state WHERE workspace_id = ${workspaceId}), 0)
          AS retained_from
    `)
    return { head: BigInt(result.rows[0].head), retainedFrom: BigInt(result.rows[0].retained_from) }
  },

  async pruneExpiredEntries(
    db: Querier,
    params: { cutoff: Date; minKeep: number; limit: number }
  ): Promise<{ prunedThrough: Map<string, bigint>; deletedCount: number }> {
    const result = await db.query<{ workspace_id: string; pruned_through: string; pruned_count: string }>(sql`
      -- threa:cross-workspace workspace_sync_sequences, l -- retention sweep across every workspace; the DELETE matches on ctid
      WITH heads AS (
        SELECT workspace_id, next_sequence - 1 AS head
        FROM workspace_sync_sequences
      ),
      victims AS (
        SELECT l.ctid
        FROM sync_log l
        JOIN heads h ON h.workspace_id = l.workspace_id
        WHERE l.created_at < ${params.cutoff}
          AND l.sync_id <= h.head - ${params.minKeep}
        LIMIT ${params.limit}
      ),
      deleted AS (
        DELETE FROM sync_log l
        USING victims v
        WHERE l.ctid = v.ctid
        RETURNING l.workspace_id, l.sync_id
      ),
      agg AS (
        SELECT workspace_id, MAX(sync_id) AS pruned_through, COUNT(*) AS pruned_count
        FROM deleted
        GROUP BY workspace_id
      ),
      advanced AS (
        INSERT INTO sync_log_retention_state (workspace_id, retained_from)
        SELECT workspace_id, pruned_through FROM agg
        ON CONFLICT (workspace_id) DO UPDATE
          SET retained_from = GREATEST(sync_log_retention_state.retained_from, EXCLUDED.retained_from),
              updated_at = NOW()
      )
      SELECT workspace_id, pruned_through, pruned_count FROM agg
    `)
    const prunedThrough = new Map<string, bigint>()
    let deletedCount = 0
    for (const row of result.rows) {
      prunedThrough.set(row.workspace_id, BigInt(row.pruned_through))
      deletedCount += Number(row.pruned_count)
    }
    return { prunedThrough, deletedCount }
  },

  async ensureSweepState(db: Querier): Promise<void> {
    await db.query(sql`
      INSERT INTO sync_log_sweep_state (singleton, swept_until)
      VALUES ('sweep', NOW())
      ON CONFLICT (singleton) DO NOTHING
    `)
  },

  async getSweptUntil(db: Querier): Promise<Date | null> {
    const result = await db.query<{ swept_until: Date }>(sql`
      SELECT swept_until FROM sync_log_sweep_state WHERE singleton = 'sweep'
    `)
    return result.rows[0]?.swept_until ?? null
  },

  async advanceSweptUntil(db: Querier, until: Date): Promise<void> {
    await db.query(sql`
      UPDATE sync_log_sweep_state
      SET swept_until = GREATEST(swept_until, ${until})
      WHERE singleton = 'sweep'
    `)
  },

  async getFrozenCutoff(db: Querier, delayMs: number): Promise<Date> {
    const result = await db.query<{ cutoff: Date }>(sql`
      SELECT LEAST(
        NOW() - (${delayMs}::int * interval '1 millisecond'),
        COALESCE(
          (SELECT MIN(xact_start) FROM pg_stat_activity
           WHERE xact_start IS NOT NULL AND datname = current_database()),
          NOW()
        )
      ) AS cutoff
    `)
    return result.rows[0].cutoff
  },

  async listUnsequencedOutboxEvents(
    db: Querier,
    params: { since: Date; until: Date; limit: number; excludeEventTypes: ReadonlySet<string> }
  ): Promise<Array<{ id: bigint; eventType: string; payload: unknown; createdAt: Date }>> {
    const result = await db.query<{ id: string; event_type: string; payload: unknown; created_at: Date }>(sql`
      -- threa:cross-workspace s -- reconciliation across every workspace; outbox has no workspace_id
      SELECT o.id, o.event_type, o.payload, o.created_at
      FROM outbox o
      WHERE o.created_at >= ${params.since}
        AND o.created_at < ${params.until}
        AND o.event_type <> ALL(${[...params.excludeEventTypes]}::text[])
        AND NOT EXISTS (SELECT 1 FROM sync_log s WHERE s.outbox_event_id = o.id)
      ORDER BY o.id
      LIMIT ${params.limit}
    `)
    return result.rows.map((row) => ({
      id: BigInt(row.id),
      eventType: row.event_type,
      payload: row.payload,
      createdAt: row.created_at,
    }))
  },
}
