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

export function unfinishedQueueMessageSql(alias = "queue_messages") {
  return sql.raw(`${alias}.completed_at IS NULL AND ${alias}.cancelled_at IS NULL AND ${alias}.dlq_at IS NULL`)
}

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
      if (!a.processAfter) return 1
      if (!b.processAfter) return -1
      return a.processAfter.getTime() - b.processAfter.getTime()
    })

    return messages
  },

  async batchRenewClaims(db: Querier, params: BatchRenewClaimsParams): Promise<number> {
    const result = await db.query(
      sql`
        -- threa:cross-workspace queue_messages -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
        UPDATE queue_messages
        SET claimed_until = GREATEST(claimed_until, ${params.claimedUntil})
        WHERE id = ANY(${params.messageIds})
          AND claimed_by = ${params.claimedBy}
          AND ${unfinishedQueueMessageSql()}
      `
    )

    return result.rowCount ?? 0
  },

  async complete(db: Querier, params: CompleteParams): Promise<void> {
    const result = await db.query(
      sql`
        -- threa:cross-workspace queue_messages -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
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

  async lockClaim(db: Querier, claim: QueueClaim): Promise<{ claimedUntil: Date } | null> {
    const result = await db.query<{ claimed_until: Date }>(
      sql`
        -- threa:cross-workspace queue_messages -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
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

  async cancelById(db: Querier, messageId: string): Promise<boolean> {
    const result = await db.query(
      sql`
        -- threa:cross-workspace queue_messages -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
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

  async fail(db: Querier, params: FailParams): Promise<void> {
    const result = await db.query(
      sql`
        -- threa:cross-workspace queue_messages -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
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

  async defer(db: Querier, params: DeferParams): Promise<void> {
    const result = await db.query(
      sql`
        -- threa:cross-workspace queue_messages -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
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

  async wake(db: Querier, messageId: string): Promise<void> {
    await db.query(
      sql`
        -- threa:cross-workspace queue_messages -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
        UPDATE queue_messages
        SET process_after = GREATEST(NOW(), claimed_at + INTERVAL '1 microsecond')
        WHERE id = ${messageId}
          AND (process_after > NOW() OR claimed_by IS NOT NULL)
          AND ${unfinishedQueueMessageSql()}
      `
    )
  },

  async failDlq(db: Querier, params: FailDlqParams): Promise<void> {
    const result = await db.query(
      sql`
        -- threa:cross-workspace queue_messages -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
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

  async deleteExpiredMessagesBatch(db: Querier, params: DeleteExpiredMessagesBatchParams): Promise<number> {
    if (params.limit <= 0) {
      return 0
    }

    const column = sql.raw(RETENTION_COLUMN[params.category])
    const result = await db.query(
      sql`
        -- threa:cross-workspace queue_messages -- retention sweep across every workspace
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

  async depthByQueue(db: Querier): Promise<QueueDepthRow[]> {
    const active = await db.query<{
      queue_name: string
      pending: string
      oldest_pending_at: Date | null
    }>(
      sql`
        -- threa:cross-workspace queue_messages -- queue depth metrics across every workspace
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
      sql`
        -- threa:cross-workspace queue_messages -- queue depth metrics across every workspace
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

  async getById(db: Querier, id: string): Promise<QueueMessage | null> {
    const result = await db.query<QueueMessageRow>(
      sql`
        -- threa:cross-workspace queue_messages -- queue_messages.id is the global primary key and queue rows are never copied across workspaces
        SELECT ${SELECT_FIELDS}
        FROM queue_messages
        WHERE id = ${id}
      `
    )

    return result.rows[0] ? mapRowToMessage(result.rows[0]) : null
  },
}
