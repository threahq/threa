import { sql, type Querier } from "../db/index"

interface QueueMessageRow {
  id: string
  queue_name: string
  workspace_id: string
  payload: unknown
  process_after: Date | null
  inserted_at: Date
  claimed_at: Date | null
  claimed_by: string | null
  claimed_until: Date | null
  claimed_count: number
  failed_count: number
  last_error: string | null
  dlq_at: Date | null
  completed_at: Date | null
  cancelled_at: Date | null
}

export interface QueueMessage {
  id: string
  queueName: string
  workspaceId: string
  payload: unknown
  processAfter: Date | null
  insertedAt: Date
  claimedAt: Date | null
  claimedBy: string | null
  claimedUntil: Date | null
  claimedCount: number
  failedCount: number
  lastError: string | null
  dlqAt: Date | null
  completedAt: Date | null
  cancelledAt: Date | null
}

export interface InsertQueueMessageParams {
  id: string
  queueName: string
  workspaceId: string
  payload: unknown
  processAfter: Date
  insertedAt: Date
}

export interface ClaimNextParams {
  queueName: string
  workspaceId: string
  claimedBy: string
  claimedAt: Date
  claimedUntil: Date
  now: Date
}

/** One claim of one message: the worker id and the claim count it took the message at. */
export interface QueueClaim {
  messageId: string
  claimedBy: string
  claimedCount: number
}

export interface BatchRenewClaimsParams {
  messageIds: string[]
  claimedBy: string
  claimedUntil: Date
}

export interface CompleteParams {
  messageId: string
  claimedBy: string
  completedAt: Date
}

export interface FailParams {
  messageId: string
  claimedBy: string
  error: string
  processAfter: Date
  now: Date
}

export interface DeferParams {
  messageId: string
  claimedBy: string
  reason: string
  processAfter: Date
}

export interface FailDlqParams {
  messageId: string
  claimedBy: string
  error: string
  dlqAt: Date
}

export interface QueueDepthRow {
  queueName: string
  pending: number
  oldestPendingAt: Date | null
  dlq: number
}

export type QueueRetentionCategory = "completed" | "cancelled" | "dlq"

export interface DeleteExpiredMessagesBatchParams {
  category: QueueRetentionCategory
  cutoff: Date
  limit: number
}

const RETENTION_COLUMN: Record<QueueRetentionCategory, "completed_at" | "cancelled_at" | "dlq_at"> = {
  completed: "completed_at",
  cancelled: "cancelled_at",
  dlq: "dlq_at",
}

function mapRowToMessage(row: QueueMessageRow): QueueMessage {
  return {
    id: row.id,
    queueName: row.queue_name,
    workspaceId: row.workspace_id,
    payload: row.payload,
    processAfter: row.process_after,
    insertedAt: row.inserted_at,
    claimedAt: row.claimed_at,
    claimedBy: row.claimed_by,
    claimedUntil: row.claimed_until,
    claimedCount: row.claimed_count,
    failedCount: row.failed_count,
    lastError: row.last_error,
    dlqAt: row.dlq_at,
    completedAt: row.completed_at,
    cancelledAt: row.cancelled_at,
  }
}

/**
 * The queue message aliased `alias` has not finished: it is not completed, cancelled or dead-lettered. The same three
 * columns are the partial predicate of `idx_queue_messages_available`.
 */
export function unfinishedQueueMessageSql(alias = "queue_messages") {
  return sql.raw(`${alias}.completed_at IS NULL AND ${alias}.cancelled_at IS NULL AND ${alias}.dlq_at IS NULL`)
}

/**
 * Claimable right now — the batchClaimMessages predicate without its workspace
 * filter or terminal-state guards, which the depth query applies as a WHERE so
 * the partial index can serve it.
 */
const CLAIMABLE_NOW_PREDICATE = sql.raw(`
  process_after <= NOW()
  AND (claimed_until IS NULL OR claimed_until < NOW())
`)

const SELECT_FIELDS = sql.raw(`
  id, queue_name, workspace_id, payload,
  process_after, inserted_at,
  claimed_at, claimed_by, claimed_until, claimed_count,
  failed_count, last_error,
  dlq_at, completed_at, cancelled_at
`)

export const QueueRepository = {
  async insert(db: Querier, params: InsertQueueMessageParams): Promise<QueueMessage> {
    const result = await db.query<QueueMessageRow>(
      sql`
        INSERT INTO queue_messages (
          id, queue_name, workspace_id, payload,
          process_after, inserted_at
        ) VALUES (
          ${params.id},
          ${params.queueName},
          ${params.workspaceId},
          ${JSON.stringify(params.payload)},
          ${params.processAfter},
          ${params.insertedAt}
        )
        RETURNING ${SELECT_FIELDS}
      `
    )
    return mapRowToMessage(result.rows[0])
  },

  async batchInsert(db: Querier, messages: InsertQueueMessageParams[]): Promise<QueueMessage[]> {
    if (messages.length === 0) {
      return []
    }

    const placeholders: string[] = []
    const values: unknown[] = []
    let idx = 1

    for (const msg of messages) {
      placeholders.push(`($${idx++}, $${idx++}, $${idx++}, $${idx++}::jsonb, $${idx++}, $${idx++})`)
      values.push(msg.id, msg.queueName, msg.workspaceId, JSON.stringify(msg.payload), msg.processAfter, msg.insertedAt)
    }

    const result = await db.query<QueueMessageRow>(
      `INSERT INTO queue_messages (
        id, queue_name, workspace_id, payload,
        process_after, inserted_at
      ) VALUES ${placeholders.join(", ")}
      ON CONFLICT (id) DO NOTHING
      RETURNING
        id, queue_name, workspace_id, payload,
        process_after, inserted_at,
        claimed_at, claimed_by, claimed_until, claimed_count,
        failed_count, last_error,
        dlq_at, completed_at, cancelled_at`,
      values
    )

    return result.rows.map(mapRowToMessage)
  },

  /** FOR UPDATE SKIP LOCKED ensures only one worker claims a given message. */
  async batchClaimMessages(db: Querier, params: ClaimNextParams & { limit: number }): Promise<QueueMessage[]> {
    const result = await db.query<QueueMessageRow>(
      sql`
        WITH selected AS (
          SELECT id
          FROM queue_messages
          WHERE queue_name = ${params.queueName}
            AND workspace_id = ${params.workspaceId}
            AND process_after <= ${params.now}
            AND (claimed_until IS NULL OR claimed_until < ${params.now})
            AND ${unfinishedQueueMessageSql()}
          ORDER BY process_after ASC
          LIMIT ${params.limit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE queue_messages
        SET
          claimed_at = ${params.claimedAt},
          claimed_by = ${params.claimedBy},
          claimed_until = ${params.claimedUntil},
          claimed_count = claimed_count + 1
        FROM selected
        WHERE queue_messages.id = selected.id
          AND queue_messages.workspace_id = ${params.workspaceId}
        RETURNING
          queue_messages.id,
          queue_messages.queue_name,
          queue_messages.workspace_id,
          queue_messages.payload,
          queue_messages.process_after,
          queue_messages.inserted_at,
          queue_messages.claimed_at,
          queue_messages.claimed_by,
          queue_messages.claimed_until,
          queue_messages.claimed_count,
          queue_messages.failed_count,
          queue_messages.last_error,
          queue_messages.dlq_at,
          queue_messages.completed_at,
          queue_messages.cancelled_at
      `
    )

    const messages = result.rows.map(mapRowToMessage)
    messages.sort((a, b) => {
      // processAfter should never be null for claimed messages (only completed/DLQ have null)
      // but handle it for type safety
      if (!a.processAfter) return 1
      if (!b.processAfter) return -1
      return a.processAfter.getTime() - b.processAfter.getTime()
    })

    return messages
  },

  /**
   * Completed/cancelled/DLQ'd messages are skipped. A heartbeat must not shorten
   * a claim that its handler extended to cover an external operation.
   */
  async batchRenewClaims(db: Querier, params: BatchRenewClaimsParams): Promise<number> {
    const result = await db.query(
      // eslint-disable-next-line threa/workspace-scoped-sql -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
      sql`
        UPDATE queue_messages
        SET claimed_until = GREATEST(claimed_until, ${params.claimedUntil})
        WHERE id = ANY(${params.messageIds})
          AND claimed_by = ${params.claimedBy}
          AND ${unfinishedQueueMessageSql()}
      `
    )

    return result.rowCount ?? 0
  },

  /** Verifies claimedBy so only the claiming worker completes the message. */
  async complete(db: Querier, params: CompleteParams): Promise<void> {
    const result = await db.query(
      // eslint-disable-next-line threa/workspace-scoped-sql -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
      sql`
        UPDATE queue_messages
        SET
          completed_at = ${params.completedAt},
          process_after = NULL,
          claimed_by = NULL,
          claimed_until = NULL
        WHERE id = ${params.messageId}
          AND claimed_by = ${params.claimedBy}
          AND completed_at IS NULL
      `
    )

    if ((result.rowCount ?? 0) === 0) {
      throw new Error(`Failed to complete message ${params.messageId}: not found or wrong claimedBy`)
    }
  },

  /**
   * Row-lock a message for the caller's transaction while `claim` still owns
   * it, returning its claim expiry; null once the message finished or another
   * claim took it over. `claimedCount` pins the claim generation.
   */
  async lockClaim(db: Querier, claim: QueueClaim): Promise<{ claimedUntil: Date } | null> {
    const result = await db.query<{ claimed_until: Date }>(
      // eslint-disable-next-line threa/workspace-scoped-sql -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
      sql`
        SELECT claimed_until FROM queue_messages
        WHERE id = ${claim.messageId}
          AND claimed_by = ${claim.claimedBy}
          AND claimed_count = ${claim.claimedCount}
          AND ${unfinishedQueueMessageSql()}
        FOR UPDATE
      `
    )
    const row = result.rows[0]
    return row ? { claimedUntil: row.claimed_until } : null
  },

  /**
   * Cancel a pending queue message. Used when the upstream domain entity no
   * longer needs the job (e.g. a saved message marked done — the pending
   * reminder should not fire).
   *
   * Skips rows that are actively claimed by a worker so we don't clobber the
   * worker's own completion path (which matches on claimed_by). When the
   * worker's handler runs, it is expected to re-check domain state and
   * no-op if the entity no longer warrants the job — then complete normally
   * with its claim intact.
   *
   * Returns true if a row was cancelled, false if it was missing, already
   * completed/cancelled, or in flight.
   */
  async cancelById(db: Querier, messageId: string): Promise<boolean> {
    const result = await db.query(
      // eslint-disable-next-line threa/workspace-scoped-sql -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
      sql`
        UPDATE queue_messages
        SET
          cancelled_at = NOW(),
          process_after = NULL
        WHERE id = ${messageId}
          AND completed_at IS NULL
          AND cancelled_at IS NULL
          AND claimed_by IS NULL
      `
    )
    return (result.rowCount ?? 0) > 0
  },

  /**
   * Record failure and set retry backoff (does NOT move to DLQ). Verifies
   * claimedBy so only the claiming worker records the failure.
   */
  async fail(db: Querier, params: FailParams): Promise<void> {
    const result = await db.query(
      // eslint-disable-next-line threa/workspace-scoped-sql -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
      sql`
        UPDATE queue_messages
        SET
          failed_count = failed_count + 1,
          last_error = ${params.error},
          process_after = ${params.processAfter},
          claimed_by = NULL,
          claimed_until = NULL
        WHERE id = ${params.messageId}
          AND claimed_by = ${params.claimedBy}
          AND completed_at IS NULL
          AND dlq_at IS NULL
      `
    )

    if ((result.rowCount ?? 0) === 0) {
      throw new Error(`Failed to record failure for message ${params.messageId}: not found or wrong claimedBy`)
    }
  },

  /**
   * Release the claim and run again later without spending a retry: the work did
   * not fail, it was not allowed to start yet. A claim only takes a message whose
   * `process_after` is at or before its `claimed_at`, so one past it was woken
   * during this claim and runs again now.
   */
  async defer(db: Querier, params: DeferParams): Promise<void> {
    const result = await db.query(
      // eslint-disable-next-line threa/workspace-scoped-sql -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
      sql`
        UPDATE queue_messages
        SET
          last_error = ${params.reason},
          process_after = CASE WHEN process_after > claimed_at THEN NOW() ELSE ${params.processAfter} END,
          claimed_by = NULL,
          claimed_until = NULL
        WHERE id = ${params.messageId}
          AND claimed_by = ${params.claimedBy}
          AND completed_at IS NULL
          AND dlq_at IS NULL
      `
    )

    if ((result.rowCount ?? 0) === 0) {
      throw new Error(`Failed to defer message ${params.messageId}: not found or wrong claimedBy`)
    }
  },

  /**
   * Makes a waiting message claimable now. A deferred message has its deferral ended. A message a worker holds gets
   * `process_after` moved past its `claimed_at`, the mark `defer` reads, so a wake that lands between a worker's
   * decision to wait and its deferral is not slept through. A message already due and unclaimed is left as it is.
   */
  async wake(db: Querier, messageId: string): Promise<void> {
    await db.query(
      // eslint-disable-next-line threa/workspace-scoped-sql -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
      sql`
        UPDATE queue_messages
        SET process_after = GREATEST(NOW(), claimed_at + INTERVAL '1 microsecond')
        WHERE id = ${messageId}
          AND (process_after > NOW() OR claimed_by IS NOT NULL)
          AND ${unfinishedQueueMessageSql()}
      `
    )
  },

  /** Verifies claimedBy so only the claiming worker moves the message to DLQ. */
  async failDlq(db: Querier, params: FailDlqParams): Promise<void> {
    const result = await db.query(
      // eslint-disable-next-line threa/workspace-scoped-sql -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
      sql`
        UPDATE queue_messages
        SET
          dlq_at = ${params.dlqAt},
          last_error = ${params.error},
          process_after = NULL,
          claimed_by = NULL,
          claimed_until = NULL
        WHERE id = ${params.messageId}
          AND claimed_by = ${params.claimedBy}
          AND completed_at IS NULL
          AND dlq_at IS NULL
      `
    )

    if ((result.rowCount ?? 0) === 0) {
      throw new Error(`Failed to move message ${params.messageId} to DLQ: not found or wrong claimedBy`)
    }
  },

  /**
   * Delete one batch (up to `limit`) of terminal messages in `category` whose
   * retention timestamp is older than `cutoff`. Returns rows deleted; callers
   * loop until it returns < limit. For completed/cancelled the `IS NOT NULL AND
   * < cutoff` predicate matches a single-column partial cleanup index, so the
   * ORDER BY + LIMIT is an ordered index descent. DLQ only has the composite
   * idx_queue_messages_dlq (queue_name, workspace_id, dlq_at), so its batch
   * sorts the whole partial index first — acceptable because the DLQ set stays
   * small by nature (exhausted-retry failures awaiting an operator).
   */
  async deleteExpiredMessagesBatch(db: Querier, params: DeleteExpiredMessagesBatchParams): Promise<number> {
    if (params.limit <= 0) {
      return 0
    }

    const column = sql.raw(RETENTION_COLUMN[params.category])
    const result = await db.query(
      // eslint-disable-next-line threa/workspace-scoped-sql -- retention sweep across every workspace
      sql`
        WITH candidates AS (
          SELECT id
          FROM queue_messages
          WHERE ${column} IS NOT NULL
            AND ${column} < ${params.cutoff}
          ORDER BY ${column}
          LIMIT ${params.limit}
        )
        DELETE FROM queue_messages
        USING candidates
        WHERE queue_messages.id = candidates.id
          -- Re-assert the terminal predicate: the CTE's filter is evaluated at
          -- statement snapshot, not under the row lock.
          AND queue_messages.${column} IS NOT NULL
          AND queue_messages.${column} < ${params.cutoff}
      `
    )

    return result.rowCount ?? 0
  },

  /**
   * Per-queue depth. Split in two so each aggregate matches a partial index
   * (idx_queue_messages_available / idx_queue_messages_dlq) instead of scanning
   * terminal rows, which dominate the table. The pending predicate mirrors
   * batchClaimMessages exactly (minus the workspace filter) — a row counts as
   * pending iff a worker could claim it right now — and oldestPendingAt is
   * MIN(process_after), the column that claim orders by. A queue with only
   * terminal rows yields no row at all; the sampler owns zeroing.
   */
  // Two independent snapshots (the price of hitting the partial indexes), so a
  // row moving to DLQ between them can count in both for one 15s sample.
  async depthByQueue(db: Querier): Promise<QueueDepthRow[]> {
    const active = await db.query<{
      queue_name: string
      pending: string
      oldest_pending_at: Date | null
    }>(
      // eslint-disable-next-line threa/workspace-scoped-sql -- queue depth metrics across every workspace
      sql`
        SELECT
          queue_name,
          COUNT(*) FILTER (WHERE ${CLAIMABLE_NOW_PREDICATE}) AS pending,
          MIN(process_after) FILTER (WHERE ${CLAIMABLE_NOW_PREDICATE}) AS oldest_pending_at
        FROM queue_messages
        WHERE ${unfinishedQueueMessageSql()}
        GROUP BY queue_name
      `
    )

    const dlq = await db.query<{ queue_name: string; dlq: string }>(
      // eslint-disable-next-line threa/workspace-scoped-sql -- queue depth metrics across every workspace
      sql`
        SELECT queue_name, COUNT(*) AS dlq
        FROM queue_messages
        WHERE dlq_at IS NOT NULL
        GROUP BY queue_name
      `
    )

    const byQueue = new Map<string, QueueDepthRow>()
    for (const row of active.rows) {
      byQueue.set(row.queue_name, {
        queueName: row.queue_name,
        pending: Number(row.pending),
        oldestPendingAt: row.oldest_pending_at,
        dlq: 0,
      })
    }
    for (const row of dlq.rows) {
      const existing = byQueue.get(row.queue_name)
      if (existing) {
        existing.dlq = Number(row.dlq)
        continue
      }
      byQueue.set(row.queue_name, {
        queueName: row.queue_name,
        pending: 0,
        oldestPendingAt: null,
        dlq: Number(row.dlq),
      })
    }

    return [...byQueue.values()]
  },

  /** For testing/debugging. */
  async getById(db: Querier, id: string): Promise<QueueMessage | null> {
    const result = await db.query<QueueMessageRow>(
      // eslint-disable-next-line threa/workspace-scoped-sql -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
      sql`
        SELECT ${SELECT_FIELDS}
        FROM queue_messages
        WHERE id = ${id}
      `
    )

    return result.rows[0] ? mapRowToMessage(result.rows[0]) : null
  },
}
