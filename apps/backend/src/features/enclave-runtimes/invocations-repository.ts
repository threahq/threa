import type { Querier } from "../../db"
import { sql } from "../../db"

export const EnclaveInvocationStatuses = {
  PENDING: "pending",
  CLAIMED: "claimed",
  COMPLETED: "completed",
  FAILED: "failed",
  PARKED: "parked",
} as const

export type EnclaveInvocationStatus = (typeof EnclaveInvocationStatuses)[keyof typeof EnclaveInvocationStatuses]

const KNOWN_STATUSES = new Set<string>(Object.values(EnclaveInvocationStatuses))

export const ENCLAVE_CLAIM_TTL_SECONDS = 60

export const ENCLAVE_CLAIM_MAX_ATTEMPTS = 5

export const ENCLAVE_PENDING_PARK_AFTER_MS = 15 * 60 * 1000

export interface EnclaveInvocation {
  id: string
  workspaceId: string
  streamId: string
  rootStreamId: string
  messageId: string
  triggeredBy: string
  status: EnclaveInvocationStatus
  claimedByKeyId: string | null
  claimToken: string | null
  claimExpiresAt: Date | null
  sessionId: string | null
  attempts: number
  errorMessage: string | null
  createdAt: Date
  updatedAt: Date
  completedAt: Date | null
}

export interface UnservablePendingInvocation {
  id: string
  workspaceId: string
  rootStreamId: string
  ownerUserId: string
  createdAt: Date
}

interface UnservablePendingRow {
  id: string
  workspace_id: string
  root_stream_id: string
  owner_user_id: string
  created_at: Date
}

interface EnclaveInvocationRow {
  id: string
  workspace_id: string
  stream_id: string
  root_stream_id: string
  message_id: string
  triggered_by: string
  status: string
  claimed_by_key_id: string | null
  claim_token: string | null
  claim_expires_at: Date | null
  session_id: string | null
  attempts: number
  error_message: string | null
  created_at: Date
  updated_at: Date
  completed_at: Date | null
}

function mapRow(row: EnclaveInvocationRow): EnclaveInvocation {
  if (!KNOWN_STATUSES.has(row.status)) throw new Error(`Unknown enclave invocation status: ${row.status}`)
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    streamId: row.stream_id,
    rootStreamId: row.root_stream_id,
    messageId: row.message_id,
    triggeredBy: row.triggered_by,
    status: row.status as EnclaveInvocationStatus,
    claimedByKeyId: row.claimed_by_key_id,
    claimToken: row.claim_token,
    claimExpiresAt: row.claim_expires_at,
    sessionId: row.session_id,
    attempts: row.attempts,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  }
}

export interface InsertEnclaveInvocationParams {
  id: string
  workspaceId: string
  streamId: string
  rootStreamId: string
  messageId: string
  triggeredBy: string
}

export const EnclaveInvocationsRepository = {
  async insertPending(db: Querier, params: InsertEnclaveInvocationParams): Promise<boolean> {
    const result = await db.query(sql`
      INSERT INTO enclave_invocations (id, workspace_id, stream_id, root_stream_id, message_id, triggered_by)
      VALUES (${params.id}, ${params.workspaceId}, ${params.streamId}, ${params.rootStreamId}, ${params.messageId}, ${params.triggeredBy})
      ON CONFLICT (workspace_id, message_id) DO NOTHING
    `)
    return (result.rowCount ?? 0) > 0
  },

  async insertOrReopen(db: Querier, params: InsertEnclaveInvocationParams): Promise<boolean> {
    const result = await db.query(sql`
      INSERT INTO enclave_invocations (id, workspace_id, stream_id, root_stream_id, message_id, triggered_by)
      VALUES (${params.id}, ${params.workspaceId}, ${params.streamId}, ${params.rootStreamId}, ${params.messageId}, ${params.triggeredBy})
      ON CONFLICT (workspace_id, message_id) DO UPDATE
        SET status = 'pending',
            claimed_by_key_id = NULL,
            claim_token = NULL,
            claim_expires_at = NULL,
            session_id = NULL,
            attempts = 0,
            error_message = NULL,
            completed_at = NULL,
            updated_at = NOW()
        WHERE enclave_invocations.status IN ('completed', 'failed', 'parked')
    `)
    return (result.rowCount ?? 0) > 0
  },

  async findNextClaimable(
    db: Querier,
    params: { keyId: string; maxAttempts: number }
  ): Promise<EnclaveInvocation | null> {
    const result = await db.query<EnclaveInvocationRow>(sql`
      -- threa:cross-workspace i -- global claim poll across workspaces; every join matches on workspace_id
      SELECT i.* FROM enclave_invocations i
      WHERE (i.status = 'pending' OR (i.status = 'claimed' AND i.claim_expires_at < NOW()))
        AND i.attempts < ${params.maxAttempts}
        AND EXISTS (
          SELECT 1
          FROM stream_e2e_key_wraps w
          JOIN e2e_streams e
            ON e.workspace_id = i.workspace_id AND e.stream_id = i.root_stream_id
          WHERE w.workspace_id = i.workspace_id
            AND w.stream_id = i.root_stream_id
            AND w.recipient_kind = 'enclave'
            AND w.recipient_key_id = ${params.keyId}
            AND w.key_generation = e.current_key_generation
        )
        AND EXISTS (
          SELECT 1
          FROM stream_e2e_key_wraps w
          JOIN messages m ON m.id = i.message_id AND m.workspace_id = i.workspace_id
          WHERE w.workspace_id = i.workspace_id
            AND w.stream_id = i.root_stream_id
            AND w.recipient_kind = 'enclave'
            AND w.recipient_key_id = ${params.keyId}
            AND w.key_generation = (m.envelope ->> 'keyGeneration')::int
        )
      ORDER BY i.created_at ASC, i.id ASC
      LIMIT 1
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async claimNext(
    db: Querier,
    workspaceId: string,
    params: { invocationId: string; keyId: string; claimToken: string; claimTtlSeconds: number; maxAttempts: number }
  ): Promise<EnclaveInvocation | null> {
    const result = await db.query<EnclaveInvocationRow>(sql`
      WITH live_key AS (
        SELECT 1 FROM enclave_runtimes
        WHERE key_id = ${params.keyId} AND revoked_at IS NULL
        FOR SHARE
      ),
      candidate AS (
        SELECT i.id FROM enclave_invocations i
        WHERE i.workspace_id = ${workspaceId}
          AND EXISTS (SELECT 1 FROM live_key)
          AND (i.status = 'pending' OR (i.status = 'claimed' AND i.claim_expires_at < NOW()))
          AND i.id = ${params.invocationId}
          AND i.attempts < ${params.maxAttempts}
          AND EXISTS (
            SELECT 1
            FROM stream_e2e_key_wraps w
            JOIN e2e_streams e
              ON e.workspace_id = i.workspace_id AND e.stream_id = i.root_stream_id
            WHERE w.workspace_id = i.workspace_id
              AND w.stream_id = i.root_stream_id
              AND w.recipient_kind = 'enclave'
              AND w.recipient_key_id = ${params.keyId}
              AND w.key_generation = e.current_key_generation
          )
          AND EXISTS (
            SELECT 1
            FROM stream_e2e_key_wraps w
            JOIN messages m ON m.id = i.message_id AND m.workspace_id = i.workspace_id
            WHERE w.workspace_id = i.workspace_id
              AND w.stream_id = i.root_stream_id
              AND w.recipient_kind = 'enclave'
              AND w.recipient_key_id = ${params.keyId}
              AND w.key_generation = (m.envelope ->> 'keyGeneration')::int
          )
        FOR UPDATE OF i SKIP LOCKED
      )
      UPDATE enclave_invocations i
      SET status = 'claimed',
          claimed_by_key_id = ${params.keyId},
          claim_token = ${params.claimToken},
          claim_expires_at = NOW() + (${params.claimTtlSeconds} || ' seconds')::interval,
          attempts = attempts + 1,
          updated_at = NOW()
      FROM candidate
      WHERE i.id = candidate.id AND i.workspace_id = ${workspaceId}
      RETURNING i.*
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async attachSession(db: Querier, params: { workspaceId: string; id: string; sessionId: string }): Promise<void> {
    await db.query(sql`
      UPDATE enclave_invocations
      SET session_id = ${params.sessionId}, updated_at = NOW()
      WHERE workspace_id = ${params.workspaceId} AND id = ${params.id} AND status = 'claimed'
    `)
  },

  async completeClaimed(db: Querier, workspaceId: string, id: string): Promise<void> {
    await db.query(sql`
      UPDATE enclave_invocations
      SET status = 'completed', completed_at = NOW(), updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND id = ${id} AND status = 'claimed'
    `)
  },

  async failClaimed(
    db: Querier,
    params: { workspaceId: string; id: string; keyId: string; claimToken: string; errorMessage: string }
  ): Promise<void> {
    await db.query(sql`
      UPDATE enclave_invocations
      SET status = 'failed', error_message = ${params.errorMessage}, updated_at = NOW()
      WHERE workspace_id = ${params.workspaceId}
        AND id = ${params.id}
        AND status = 'claimed'
        AND claimed_by_key_id = ${params.keyId}
        AND claim_token = ${params.claimToken}
        AND claim_expires_at > NOW()
    `)
  },

  async completeBySession(db: Querier, workspaceId: string, sessionId: string): Promise<void> {
    await db.query(sql`
      UPDATE enclave_invocations
      SET status = 'completed', completed_at = NOW(), updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND session_id = ${sessionId} AND status = 'claimed'
    `)
  },

  async failBySession(
    db: Querier,
    params: { workspaceId: string; sessionId: string; errorMessage: string }
  ): Promise<void> {
    await db.query(sql`
      UPDATE enclave_invocations
      SET status = 'failed', error_message = ${params.errorMessage}, updated_at = NOW()
      WHERE workspace_id = ${params.workspaceId} AND session_id = ${params.sessionId} AND status = 'claimed'
    `)
  },

  async renewBySession(
    db: Querier,
    params: { workspaceId: string; sessionId: string; claimTtlSeconds: number }
  ): Promise<void> {
    await db.query(sql`
      UPDATE enclave_invocations
      SET claim_expires_at = NOW() + (${params.claimTtlSeconds} || ' seconds')::interval, updated_at = NOW()
      WHERE workspace_id = ${params.workspaceId}
        AND session_id = ${params.sessionId}
        AND status = 'claimed'
        AND claim_expires_at > NOW()
    `)
  },

  async parkExhausted(db: Querier, params: { maxAttempts: number }): Promise<EnclaveInvocation[]> {
    const result = await db.query<EnclaveInvocationRow>(sql`
      -- threa:cross-workspace enclave_invocations -- poll-cadence sweep across workspaces
      UPDATE enclave_invocations
      SET status = 'parked',
          error_message = COALESCE(error_message, 'Claim attempts exhausted without completion'),
          updated_at = NOW()
      WHERE status = 'claimed' AND claim_expires_at < NOW() AND attempts >= ${params.maxAttempts}
      RETURNING *
    `)
    return result.rows.map(mapRow)
  },

  async findStalePending(
    db: Querier,
    params: { pendingMaxAgeMs: number }
  ): Promise<Array<{ id: string; workspaceId: string }>> {
    const result = await db.query<{ id: string; workspace_id: string }>(sql`
      -- threa:cross-workspace enclave_invocations -- poll-cadence sweep across workspaces
      SELECT id, workspace_id FROM enclave_invocations
      WHERE status = 'pending' AND created_at < NOW() - (${params.pendingMaxAgeMs} || ' milliseconds')::interval
      ORDER BY created_at ASC, id ASC
    `)
    return result.rows.map((row) => ({ id: row.id, workspaceId: row.workspace_id }))
  },

  async parkStalePending(
    db: Querier,
    workspaceId: string,
    params: { id: string; pendingMaxAgeMs: number; errorMessage: string }
  ): Promise<EnclaveInvocation | null> {
    const result = await db.query<EnclaveInvocationRow>(sql`
      UPDATE enclave_invocations
      SET status = 'parked', error_message = ${params.errorMessage}, updated_at = NOW()
      WHERE workspace_id = ${workspaceId}
        AND id = ${params.id}
        AND status = 'pending'
        AND created_at < NOW() - (${params.pendingMaxAgeMs} || ' milliseconds')::interval
      RETURNING *
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async findUnservablePending(
    db: Querier,
    params: { stalenessMs: number; scope?: { workspaceId: string; rootStreamId: string; ownerUserId: string } }
  ): Promise<UnservablePendingInvocation[]> {
    const scope = params.scope
    const result = await db.query<UnservablePendingRow>(sql`
      -- threa:cross-workspace i -- sweep across workspaces when scope is omitted; every join matches on workspace_id
      SELECT i.id, i.workspace_id, i.root_stream_id, e.owner_user_id, i.created_at
      FROM enclave_invocations i
      JOIN e2e_streams e
        ON e.workspace_id = i.workspace_id AND e.stream_id = i.root_stream_id
      WHERE i.status = 'pending'
        AND (
          ${scope === undefined}
          OR (
            i.workspace_id = ${scope?.workspaceId ?? null}
            AND i.root_stream_id = ${scope?.rootStreamId ?? null}
            AND e.owner_user_id = ${scope?.ownerUserId ?? null}
          )
        )
        AND EXISTS (
          SELECT 1 FROM enclave_runtimes r
          WHERE r.revoked_at IS NULL
            AND r.last_seen_at > NOW() - (${params.stalenessMs} * INTERVAL '1 millisecond')
        )
        AND NOT EXISTS (
          SELECT 1 FROM enclave_runtimes r
          WHERE r.revoked_at IS NULL
            AND r.last_seen_at > NOW() - (${params.stalenessMs} * INTERVAL '1 millisecond')
            AND EXISTS (
              SELECT 1 FROM stream_e2e_key_wraps w
              WHERE w.workspace_id = i.workspace_id
                AND w.stream_id = i.root_stream_id
                AND w.recipient_kind = 'enclave'
                AND w.recipient_key_id = r.key_id
                AND w.key_generation = e.current_key_generation
            )
            AND EXISTS (
              SELECT 1 FROM stream_e2e_key_wraps w
              JOIN messages m ON m.id = i.message_id AND m.workspace_id = i.workspace_id
              WHERE w.workspace_id = i.workspace_id
                AND w.stream_id = i.root_stream_id
                AND w.recipient_kind = 'enclave'
                AND w.recipient_key_id = r.key_id
                AND w.key_generation = (m.envelope ->> 'keyGeneration')::int
            )
        )
      ORDER BY i.created_at ASC, i.id ASC
    `)
    return result.rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      rootStreamId: row.root_stream_id,
      ownerUserId: row.owner_user_id,
      createdAt: row.created_at,
    }))
  },
}
