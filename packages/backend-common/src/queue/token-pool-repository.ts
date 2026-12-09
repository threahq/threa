import { sql, type Querier } from "../db/index"
import { tokenId } from "../id"
import { unfinishedQueueMessageSql } from "./repository"

interface QueueTokenRow {
  id: string
  queue_name: string
  workspace_id: string
  leased_at: Date
  leased_by: string
  leased_until: Date
  next_process_after: Date
  created_at: Date
}

export interface QueueToken {
  id: string
  queueName: string
  workspaceId: string
  leasedAt: Date
  leasedBy: string
  leasedUntil: Date
  nextProcessAfter: Date
  createdAt: Date
}

export interface BatchLeaseTokensParams {
  leasedBy: string
  leasedAt: Date
  leasedUntil: Date
  now: Date
  limit: number
  queueNames: string[]
  fairnessMode?: "workspace" | "none"
}

export interface RenewLeaseParams {
  tokenId: string
  leasedBy: string
  leasedUntil: Date
}

export interface DeleteTokenParams {
  tokenId: string
  leasedBy: string
}

export interface DeleteExpiredTokensParams {
  now: Date
}

function mapRowToToken(row: QueueTokenRow): QueueToken {
  return {
    id: row.id,
    queueName: row.queue_name,
    workspaceId: row.workspace_id,
    leasedAt: row.leased_at,
    leasedBy: row.leased_by,
    leasedUntil: row.leased_until,
    nextProcessAfter: row.next_process_after,
    createdAt: row.created_at,
  }
}

const SELECT_FIELDS = sql.raw(`
  id, queue_name, workspace_id,
  leased_at, leased_by, leased_until,
  next_process_after, created_at
`)

export const TokenPoolRepository = {
  async batchLeaseTokens(db: Querier, params: BatchLeaseTokensParams): Promise<QueueToken[]> {
    const fairnessMode = params.fairnessMode ?? "workspace"

    const tokenIds = Array.from({ length: params.limit }, () => tokenId())

    const result =
      fairnessMode === "workspace"
        ? await db.query<QueueTokenRow>(
            sql`
              -- threa:cross-workspace queue_messages -- token leasing across every workspace, grouped and joined per (queue_name, workspace_id)
              WITH available_pairs AS (
                SELECT
                  queue_name,
                  workspace_id,
                  MIN(process_after) AS next_process_after,
                  COUNT(*) AS pending_count
                FROM queue_messages
                WHERE process_after <= ${params.now}
                  -- Must mirror idx_queue_messages_available's partial predicate or the planner seq-scans.
                  AND ${unfinishedQueueMessageSql()}
                  AND (claimed_until IS NULL OR claimed_until < ${params.now})
                  AND queue_name = ANY(${params.queueNames})
                GROUP BY queue_name, workspace_id
              ),
              pairs_without_tokens AS (
                -- Exclude pairs that already have active tokens
                SELECT
                  ap.queue_name,
                  ap.workspace_id,
                  ap.next_process_after,
                  ap.pending_count
                FROM available_pairs ap
                LEFT JOIN queue_tokens qt ON
                  qt.queue_name = ap.queue_name
                  AND qt.workspace_id = ap.workspace_id
                  AND qt.leased_until > ${params.now}
                WHERE qt.id IS NULL
              ),
              selected_pairs AS (
                SELECT
                  queue_name,
                  workspace_id,
                  next_process_after,
                  ROW_NUMBER() OVER (ORDER BY next_process_after ASC) AS rn
                FROM pairs_without_tokens
                ORDER BY next_process_after ASC
                LIMIT ${params.limit}
              ),
              token_ids AS (
                SELECT
                  id,
                  ROW_NUMBER() OVER () AS rn
                FROM unnest(${tokenIds}::text[]) AS id
              )
              INSERT INTO queue_tokens (
                id, queue_name, workspace_id,
                leased_at, leased_by, leased_until,
                next_process_after, created_at
              )
              SELECT
                t.id,
                sp.queue_name,
                sp.workspace_id,
                ${params.leasedAt},
                ${params.leasedBy},
                ${params.leasedUntil},
                sp.next_process_after,
                ${params.leasedAt}
              FROM selected_pairs sp
              JOIN token_ids t ON t.rn = sp.rn
              RETURNING ${SELECT_FIELDS}
            `
          )
        : await db.query<QueueTokenRow>(
            sql`
              -- threa:cross-workspace queue_messages -- token leasing across every workspace, grouped and joined per (queue_name, workspace_id)
              WITH available_pairs AS (
                SELECT
                  queue_name,
                  workspace_id,
                  MIN(process_after) AS next_process_after,
                  COUNT(*) AS pending_count
                FROM queue_messages
                WHERE process_after <= ${params.now}
                  AND ${unfinishedQueueMessageSql()}
                  AND (claimed_until IS NULL OR claimed_until < ${params.now})
                  AND queue_name = ANY(${params.queueNames})
                GROUP BY queue_name, workspace_id
              ),
              expanded_slots AS (
                -- Expand each pair into up to pending_count slots so a
                -- single workspace can claim multiple concurrent tokens.
                SELECT
                  ap.queue_name,
                  ap.workspace_id,
                  ap.next_process_after,
                  generate_series(1, LEAST(ap.pending_count::int, ${params.limit}::int)) AS slot_num
                FROM available_pairs ap
              ),
              selected_pairs AS (
                -- Interleave: take slot 1 of every pair (oldest first), then
                -- slot 2 of every pair, etc. This prevents one workspace with
                -- a lot of pending work from starving another workspace that
                -- also has work ready under fairness=none.
                SELECT
                  queue_name,
                  workspace_id,
                  next_process_after,
                  ROW_NUMBER() OVER (ORDER BY slot_num ASC, next_process_after ASC) AS rn
                FROM expanded_slots
                ORDER BY slot_num ASC, next_process_after ASC
                LIMIT ${params.limit}
              ),
              token_ids AS (
                SELECT
                  id,
                  ROW_NUMBER() OVER () AS rn
                FROM unnest(${tokenIds}::text[]) AS id
              )
              INSERT INTO queue_tokens (
                id, queue_name, workspace_id,
                leased_at, leased_by, leased_until,
                next_process_after, created_at
              )
              SELECT
                t.id,
                sp.queue_name,
                sp.workspace_id,
                ${params.leasedAt},
                ${params.leasedBy},
                ${params.leasedUntil},
                sp.next_process_after,
                ${params.leasedAt}
              FROM selected_pairs sp
              JOIN token_ids t ON t.rn = sp.rn
              RETURNING ${SELECT_FIELDS}
            `
          )

    return result.rows.map(mapRowToToken)
  },

  async renewLease(db: Querier, params: RenewLeaseParams): Promise<boolean> {
    const result = await db.query(
      sql`
        -- threa:cross-workspace queue_tokens -- token ids are minted by the pool and never copied; leased_by pins the holder
        UPDATE queue_tokens
        SET leased_until = ${params.leasedUntil}
        WHERE id = ${params.tokenId}
          AND leased_by = ${params.leasedBy}
      `
    )

    return (result.rowCount ?? 0) > 0
  },

  async deleteToken(db: Querier, params: DeleteTokenParams): Promise<void> {
    const result = await db.query(
      sql`
        -- threa:cross-workspace queue_tokens -- token ids are minted by the pool and never copied; leased_by pins the holder
        DELETE FROM queue_tokens
        WHERE id = ${params.tokenId}
          AND leased_by = ${params.leasedBy}
      `
    )

    if ((result.rowCount ?? 0) === 0) {
      throw new Error(`Failed to delete token ${params.tokenId}: not found or wrong leasedBy`)
    }
  },

  async deleteExpiredTokens(db: Querier, params: DeleteExpiredTokensParams): Promise<number> {
    const result = await db.query(
      sql`
        -- threa:cross-workspace queue_tokens -- expired token sweep across every workspace
        DELETE FROM queue_tokens
        WHERE leased_until < ${params.now}
      `
    )

    return result.rowCount ?? 0
  },
}
