import { sql, type Querier } from "../../db"

const IdempotencyStatuses = {
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
} as const

interface IdempotencyKeyRow {
  fingerprint: string
  status: string
  response: Record<string, unknown> | null
}

interface IdempotencyRecord {
  fingerprint: string
  completed: boolean
  response: Record<string, unknown> | null
}

export interface IdempotencyKeyRef {
  workspaceId: string
  credential: string
  keyHash: string
}

export const IdempotencyKeyRepository = {
  async claim(
    db: Querier,
    params: IdempotencyKeyRef & { fingerprint: string; claimToken: string; leaseSeconds: number; ttlSeconds: number }
  ): Promise<boolean> {
    const result = await db.query(sql`
      INSERT INTO public_api_idempotency_keys
        (workspace_id, credential, key_hash, fingerprint, status, claim_token, claimed_at, expires_at)
      VALUES (
        ${params.workspaceId}, ${params.credential}, ${params.keyHash}, ${params.fingerprint},
        ${IdempotencyStatuses.IN_PROGRESS}, ${params.claimToken}, NOW(),
        NOW() + ${params.ttlSeconds}::int * INTERVAL '1 second'
      )
      ON CONFLICT (workspace_id, credential, key_hash) DO UPDATE
      SET fingerprint = EXCLUDED.fingerprint,
          status = EXCLUDED.status,
          claim_token = EXCLUDED.claim_token,
          response = NULL,
          claimed_at = EXCLUDED.claimed_at,
          expires_at = EXCLUDED.expires_at
      WHERE public_api_idempotency_keys.expires_at <= NOW()
         OR (
           public_api_idempotency_keys.status = ${IdempotencyStatuses.IN_PROGRESS}
           AND public_api_idempotency_keys.fingerprint = EXCLUDED.fingerprint
           AND public_api_idempotency_keys.claimed_at < NOW() - ${params.leaseSeconds}::int * INTERVAL '1 second'
         )
      RETURNING claim_token
    `)
    return result.rows.length > 0
  },

  async find(db: Querier, ref: IdempotencyKeyRef): Promise<IdempotencyRecord | null> {
    const result = await db.query<IdempotencyKeyRow>(sql`
      SELECT fingerprint, status, response
      FROM public_api_idempotency_keys
      WHERE workspace_id = ${ref.workspaceId} AND credential = ${ref.credential} AND key_hash = ${ref.keyHash}
        AND expires_at > NOW()
    `)
    const row = result.rows[0]
    if (!row) return null
    return {
      fingerprint: row.fingerprint,
      completed: row.status === IdempotencyStatuses.COMPLETED,
      response: row.response,
    }
  },

  async complete(
    db: Querier,
    params: IdempotencyKeyRef & { claimToken: string; response: Record<string, unknown>; ttlSeconds: number }
  ): Promise<void> {
    await db.query(sql`
      UPDATE public_api_idempotency_keys
      SET status = ${IdempotencyStatuses.COMPLETED},
          response = ${JSON.stringify(params.response)}::jsonb,
          expires_at = NOW() + ${params.ttlSeconds}::int * INTERVAL '1 second'
      WHERE workspace_id = ${params.workspaceId} AND credential = ${params.credential}
        AND key_hash = ${params.keyHash} AND claim_token = ${params.claimToken}
    `)
  },

  async release(db: Querier, params: IdempotencyKeyRef & { claimToken: string }): Promise<void> {
    await db.query(sql`
      DELETE FROM public_api_idempotency_keys
      WHERE workspace_id = ${params.workspaceId} AND credential = ${params.credential}
        AND key_hash = ${params.keyHash} AND claim_token = ${params.claimToken}
    `)
  },

  async deleteExpired(db: Querier, params: { limit: number }): Promise<number> {
    const result = await db.query(sql`
      -- threa:cross-workspace public_api_idempotency_keys -- the expiry sweep covers every workspace
      WITH expired AS (
        SELECT workspace_id, credential, key_hash
        FROM public_api_idempotency_keys
        WHERE expires_at <= NOW()
        LIMIT ${params.limit}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM public_api_idempotency_keys k
      USING expired e
      WHERE k.workspace_id = e.workspace_id AND k.credential = e.credential AND k.key_hash = e.key_hash
    `)
    return result.rowCount ?? 0
  },
}
