import { Pool } from "pg"
import { sql, withClient } from "../db/index"
import { withSystemScope } from "../db/db-scope"
import { opaqueToken } from "../id"
import { calculateBackoffMs } from "../backoff"
import { logger } from "../logger"
import { OutboxRepository } from "./repository"

export interface CursorLockConfig {
  pool: Pool
  listenerId: string
  lockDurationMs: number
  refreshIntervalMs: number
  maxRetries: number
  baseBackoffMs: number
  batchSize: number
  gapWindowMs?: number
  gapCeilingMs?: number
}

export type ProcessResult =
  | { status: "processed"; processedIds: bigint[] }
  | { status: "no_events" }
  | { status: "error"; error: Error; processedIds?: bigint[] }

export type ProcessedIdsMap = Record<string, string>

interface ListenerLockRow {
  listener_id: string
  last_processed_id: string
  processed_ids: ProcessedIdsMap
  retry_count: number
  retry_after: Date | null
  locked_until: Date | null
  lock_run_id: string | null
}

interface ListenerRunState {
  retry_after: Date | null
  retry_count: number
  last_error: string | null
  has_pending: boolean
}

const DEFAULT_GAP_WINDOW_MS = 1000
const DEFAULT_GAP_CEILING_MS = 60_000
const CLOCK_SKEW_PAD_MS = 1000

export interface CompactState {
  cursor: bigint
  processedIds: ProcessedIdsMap
}

export interface CompactGapOptions {
  oldestRunningTxnStart: Date | null
  gapCeilingMs?: number
}

export function compact(
  cursor: bigint,
  processedIds: ProcessedIdsMap,
  newIds: bigint[],
  now: Date,
  gapWindowMs: number,
  gapOptions?: CompactGapOptions
): CompactState {
  const merged = { ...processedIds }
  const nowIso = now.toISOString()
  for (const id of newIds) {
    merged[id.toString()] = nowIso
  }

  const cutoff = now.getTime() - gapWindowMs
  const ceilingCutoff = now.getTime() - (gapOptions?.gapCeilingMs ?? DEFAULT_GAP_CEILING_MS)
  const provenBefore = gapOptions?.oldestRunningTxnStart
    ? gapOptions.oldestRunningTxnStart.getTime() - CLOCK_SKEW_PAD_MS
    : Number.POSITIVE_INFINITY
  let maxExpired = cursor
  for (const [idStr, readAt] of Object.entries(merged)) {
    const readAtMs = new Date(readAt).getTime()
    if (readAtMs > cutoff) {
      continue
    }
    if (gapOptions && readAtMs >= provenBefore && readAtMs > ceilingCutoff) {
      continue
    }
    const id = BigInt(idStr)
    if (id > maxExpired) {
      maxExpired = id
    }
  }

  let newBase = maxExpired

  const remaining: ProcessedIdsMap = {}
  for (const [idStr, readAt] of Object.entries(merged)) {
    if (BigInt(idStr) > newBase) {
      remaining[idStr] = readAt
    }
  }

  let advanced = true
  while (advanced) {
    advanced = false
    const nextStr = (newBase + 1n).toString()
    if (remaining[nextStr] !== undefined) {
      delete remaining[nextStr]
      newBase = newBase + 1n
      advanced = true
    }
  }

  return { cursor: newBase, processedIds: remaining }
}

export function hasUnfilledGaps(cursor: bigint, processedIds: ProcessedIdsMap, newIds: bigint[]): boolean {
  const ids = [...Object.keys(processedIds).map(BigInt), ...newIds].sort((a, b) => Number(a - b))
  let expected = cursor + 1n
  for (const id of ids) {
    if (id > expected) {
      return true
    }
    if (id === expected) {
      expected += 1n
    }
  }
  return false
}

export class CursorLock {
  readonly batchSize: number

  private readonly pool: Pool
  private readonly listenerId: string
  private readonly lockDurationMs: number
  private readonly refreshIntervalMs: number
  private readonly maxRetries: number
  private readonly baseBackoffMs: number
  private readonly gapWindowMs: number
  private readonly gapCeilingMs: number

  private refreshTimer: ReturnType<typeof setInterval> | null = null
  private runId: string | null = null

  constructor(config: CursorLockConfig) {
    this.pool = config.pool
    this.listenerId = config.listenerId
    this.lockDurationMs = config.lockDurationMs
    this.refreshIntervalMs = config.refreshIntervalMs
    this.maxRetries = config.maxRetries
    this.baseBackoffMs = config.baseBackoffMs
    this.batchSize = config.batchSize
    this.gapWindowMs = config.gapWindowMs ?? DEFAULT_GAP_WINDOW_MS
    this.gapCeilingMs = config.gapCeilingMs ?? DEFAULT_GAP_CEILING_MS
  }

  run(
    processor: (cursor: bigint, processedIds: bigint[]) => Promise<ProcessResult>,
    getNow: () => Date = () => new Date()
  ): Promise<boolean> {
    return withSystemScope(() => this.runLocked(processor, getNow))
  }

  private async runLocked(
    processor: (cursor: bigint, processedIds: bigint[]) => Promise<ProcessResult>,
    getNow: () => Date
  ): Promise<boolean> {
    const now = getNow()

    const runState = await this.loadRunState(now)
    if (!runState.ready) {
      return false
    }

    const lockResult = await this.tryClaimLock(now)
    if (!lockResult) {
      return false
    }

    let { cursor } = lockResult
    let processedIdsMap = lockResult.processedIds
    let didWork = false

    try {
      this.startRefreshTimer(getNow)

      let continueProcessing = true
      while (continueProcessing) {
        const processedIdsBigints = Object.keys(processedIdsMap).map(BigInt)
        const result = await processor(cursor, processedIdsBigints)

        switch (result.status) {
          case "processed": {
            if (result.processedIds.length === 0) {
              logger.error({ listenerId: this.listenerId }, "Processor returned 'processed' with empty processedIds")
              continueProcessing = false
              break
            }

            const compacted = await this.compactWithGapGuard(cursor, processedIdsMap, result.processedIds, getNow())
            await this.persistProcessedState(compacted, getNow())
            cursor = compacted.cursor
            processedIdsMap = compacted.processedIds
            didWork = true
            break
          }

          case "no_events": {
            if (runState.hasRetryState) await this.resetRetryState(getNow())
            continueProcessing = false
            break
          }

          case "error": {
            if (result.processedIds !== undefined && result.processedIds.length > 0) {
              const compacted = await this.compactWithGapGuard(cursor, processedIdsMap, result.processedIds, getNow())
              await this.persistProcessedState(compacted, getNow())
              cursor = compacted.cursor
              processedIdsMap = compacted.processedIds
              didWork = true
            }

            const shouldRetry = await this.recordError(result.error.message, getNow())

            if (!shouldRetry) {
              const processedIdsBigints = Object.keys(processedIdsMap).map(BigInt)
              await this.moveFirstEventToDLQ(cursor, processedIdsBigints, result.error.message)
            }

            continueProcessing = false
            break
          }
        }
      }
    } finally {
      this.stopRefreshTimer()
      await this.releaseLock()
    }

    return didWork
  }

  private async compactWithGapGuard(
    cursor: bigint,
    processedIds: ProcessedIdsMap,
    newIds: bigint[],
    now: Date
  ): Promise<CompactState> {
    if (!hasUnfilledGaps(cursor, processedIds, newIds)) {
      return compact(cursor, processedIds, newIds, now, this.gapWindowMs)
    }

    const oldestRunningTxnStart = await this.fetchOldestRunningTxnStart()
    const guarded = compact(cursor, processedIds, newIds, now, this.gapWindowMs, {
      oldestRunningTxnStart,
      gapCeilingMs: this.gapCeilingMs,
    })

    const heldWithoutCeiling = compact(cursor, processedIds, newIds, now, this.gapWindowMs, {
      oldestRunningTxnStart,
      gapCeilingMs: Number.POSITIVE_INFINITY,
    })
    if (guarded.cursor > heldWithoutCeiling.cursor) {
      logger.error(
        {
          listenerId: this.listenerId,
          skippedToCursor: guarded.cursor.toString(),
          heldCursor: heldWithoutCeiling.cursor.toString(),
          gapCeilingMs: this.gapCeilingMs,
          oldestRunningTxnStart: oldestRunningTxnStart?.toISOString() ?? null,
        },
        "Gap ceiling forced the cursor past an unproven gap — a transaction predating it is still running and its events may be skipped"
      )
    }

    const unguarded = compact(cursor, processedIds, newIds, now, this.gapWindowMs)
    if (guarded.cursor < unguarded.cursor) {
      logger.warn(
        {
          listenerId: this.listenerId,
          heldCursor: guarded.cursor.toString(),
          wouldBeCursor: unguarded.cursor.toString(),
          oldestRunningTxnStart: oldestRunningTxnStart?.toISOString() ?? null,
        },
        "Holding outbox gap open: a transaction predating the gap is still running"
      )
    }

    return guarded
  }

  private async fetchOldestRunningTxnStart(): Promise<Date | null> {
    const result = await this.pool.query<{ oldest: Date | null }>(sql`
      SELECT MIN(xact_start) AS oldest
      FROM pg_stat_activity
      WHERE xact_start IS NOT NULL AND datname = current_database()
    `)
    return result.rows[0]?.oldest ?? null
  }

  private async loadRunState(now: Date): Promise<{ ready: boolean; hasRetryState: boolean }> {
    const result = await this.pool.query<ListenerRunState>(sql`
      SELECT
        retry_after,
        retry_count,
        last_error,
        (
          processed_ids <> '{}'::jsonb
          OR EXISTS (SELECT 1 FROM outbox o WHERE o.id > outbox_listeners.last_processed_id)
        ) AS has_pending
      FROM outbox_listeners
      WHERE listener_id = ${this.listenerId}
    `)

    if (result.rows.length === 0) {
      return { ready: false, hasRetryState: false }
    }

    const row = result.rows[0]
    const hasRetryState = row.retry_count > 0 || row.retry_after !== null || row.last_error !== null
    if (row.retry_after !== null && now < row.retry_after) {
      return { ready: false, hasRetryState: false }
    }
    if (!row.has_pending && !hasRetryState) {
      return { ready: false, hasRetryState: false }
    }
    return { ready: true, hasRetryState }
  }

  private async tryClaimLock(now: Date): Promise<{ cursor: bigint; processedIds: ProcessedIdsMap } | null> {
    this.runId = opaqueToken()
    const lockedUntil = new Date(now.getTime() + this.lockDurationMs)

    const clockDriftPadMs = 100

    const result = await this.pool.query<ListenerLockRow>(sql`
      UPDATE outbox_listeners
      SET
        locked_until = ${lockedUntil},
        lock_run_id = ${this.runId},
        updated_at = ${now}
      WHERE listener_id = ${this.listenerId}
        AND (locked_until IS NULL OR locked_until < ${new Date(now.getTime() + clockDriftPadMs)})
        AND (retry_after IS NULL OR retry_after <= ${now})
      RETURNING
        listener_id,
        last_processed_id,
        processed_ids,
        retry_count,
        retry_after,
        locked_until,
        lock_run_id
    `)

    if (result.rows.length === 0) {
      this.runId = null
      return null
    }

    const row = result.rows[0]
    return {
      cursor: BigInt(row.last_processed_id),
      processedIds: (row.processed_ids ?? {}) as ProcessedIdsMap,
    }
  }

  private startRefreshTimer(getNow: () => Date): void {
    this.refreshTimer = setInterval(() => {
      this.refreshLock(getNow).catch((err) => {
        logger.error({ err, listenerId: this.listenerId }, "Failed to refresh cursor lock")
      })
    }, this.refreshIntervalMs)
  }

  private stopRefreshTimer(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer)
      this.refreshTimer = null
    }
  }

  private async refreshLock(getNow: () => Date): Promise<void> {
    if (!this.runId) return

    const now = getNow()
    const lockedUntil = new Date(now.getTime() + this.lockDurationMs)

    await this.pool.query(sql`
      UPDATE outbox_listeners
      SET
        locked_until = ${lockedUntil},
        updated_at = ${now}
      WHERE listener_id = ${this.listenerId}
        AND lock_run_id = ${this.runId}
    `)
  }

  private async releaseLock(): Promise<void> {
    if (!this.runId) return

    await this.pool.query(sql`
      UPDATE outbox_listeners
      SET
        locked_until = NULL,
        lock_run_id = NULL,
        updated_at = NOW()
      WHERE listener_id = ${this.listenerId}
        AND lock_run_id = ${this.runId}
    `)

    this.runId = null
  }

  private async persistProcessedState(state: CompactState, now: Date): Promise<void> {
    await this.pool.query(sql`
      UPDATE outbox_listeners
      SET
        last_processed_id = GREATEST(last_processed_id, ${state.cursor.toString()}),
        processed_ids = ${JSON.stringify(state.processedIds)},
        last_processed_at = ${now},
        retry_count = 0,
        retry_after = NULL,
        last_error = NULL,
        updated_at = ${now}
      WHERE listener_id = ${this.listenerId}
    `)
  }

  private async resetRetryState(now: Date): Promise<void> {
    await this.pool.query(sql`
      UPDATE outbox_listeners
      SET
        retry_count = 0,
        retry_after = NULL,
        last_error = NULL,
        updated_at = ${now}
      WHERE listener_id = ${this.listenerId}
        AND (retry_count > 0 OR retry_after IS NOT NULL OR last_error IS NOT NULL)
    `)
  }

  private async recordError(errorMessage: string, now: Date): Promise<boolean> {
    return withClient(this.pool, async (client) => {
      const current = await client.query<{ retry_count: number }>(sql`
        SELECT retry_count
        FROM outbox_listeners
        WHERE listener_id = ${this.listenerId}
      `)

      if (current.rows.length === 0) {
        return false
      }

      const newRetryCount = current.rows[0].retry_count + 1

      if (newRetryCount > this.maxRetries) {
        return false
      }

      const backoffMs = calculateBackoffMs({ baseMs: this.baseBackoffMs, retryCount: newRetryCount })
      const retryAfter = new Date(now.getTime() + backoffMs)

      await client.query(sql`
        UPDATE outbox_listeners
        SET
          retry_count = ${newRetryCount},
          retry_after = ${retryAfter},
          last_error = ${errorMessage},
          updated_at = ${now}
        WHERE listener_id = ${this.listenerId}
      `)

      logger.warn(
        { listenerId: this.listenerId, retryCount: newRetryCount, retryAfter: retryAfter.toISOString() },
        "Recorded error, will retry after backoff"
      )

      return true
    })
  }

  private async moveFirstEventToDLQ(cursor: bigint, processedIds: bigint[], errorMessage: string): Promise<void> {
    await withClient(this.pool, async (client) => {
      const events = await OutboxRepository.fetchAfterId(client, cursor, 1, processedIds)
      if (events.length === 0) {
        logger.warn({ listenerId: this.listenerId, cursor: cursor.toString() }, "No event to move to DLQ")
        return
      }

      const event = events[0]

      await client.query(sql`
        INSERT INTO outbox_dead_letters (listener_id, outbox_event_id, error)
        VALUES (${this.listenerId}, ${event.id.toString()}, ${errorMessage})
      `)

      const processedIdsMap: ProcessedIdsMap = {}
      for (const id of processedIds) {
        processedIdsMap[id.toString()] = new Date().toISOString()
      }
      const compacted = compact(cursor, processedIdsMap, [event.id], new Date(), 0)

      await client.query(sql`
        UPDATE outbox_listeners
        SET
          last_processed_id = GREATEST(last_processed_id, ${compacted.cursor.toString()}),
          processed_ids = ${JSON.stringify(compacted.processedIds)},
          last_processed_at = NOW(),
          retry_count = 0,
          retry_after = NULL,
          last_error = NULL,
          updated_at = NOW()
        WHERE listener_id = ${this.listenerId}
      `)

      logger.error(
        { listenerId: this.listenerId, eventId: event.id.toString(), eventType: event.eventType },
        "Moved event to dead letter queue after max retries"
      )
    })
  }
}

export async function ensureListener(pool: Pool, listenerId: string, startFromId: bigint): Promise<void> {
  await pool.query(sql`
    INSERT INTO outbox_listeners (listener_id, last_processed_id)
    VALUES (${listenerId}, ${startFromId.toString()})
    ON CONFLICT (listener_id) DO NOTHING
  `)
}

export async function ensureListenerFromLatest(pool: Pool, listenerId: string): Promise<void> {
  await pool.query(sql`
    INSERT INTO outbox_listeners (listener_id, last_processed_id)
    SELECT ${listenerId}, COALESCE(MAX(id), 0)
    FROM outbox
    ON CONFLICT (listener_id) DO NOTHING
  `)
}
