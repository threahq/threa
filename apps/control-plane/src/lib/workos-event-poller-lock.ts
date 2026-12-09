import { randomUUID } from "crypto"
import type { Pool } from "pg"
import { calculateBackoffMs, logger, sql, withClient } from "@threahq/backend-common"

export interface WorkosEventPollerLockConfig {
  pool: Pool
  name: string
  lockDurationMs: number
  refreshIntervalMs: number
  maxRetries: number
  baseBackoffMs: number
}

interface PollerStateRow {
  name: string
  last_event_id: string | null
  last_event_at: Date | null
  retry_count: number
  retry_after: Date | null
}

export class WorkosEventPollerLock {
  private readonly pool: Pool
  private readonly name: string
  private readonly lockDurationMs: number
  private readonly refreshIntervalMs: number
  private readonly maxRetries: number
  private readonly baseBackoffMs: number

  private refreshTimer: ReturnType<typeof setInterval> | null = null
  private runId: string | null = null

  constructor(config: WorkosEventPollerLockConfig) {
    this.pool = config.pool
    this.name = config.name
    this.lockDurationMs = config.lockDurationMs
    this.refreshIntervalMs = config.refreshIntervalMs
    this.maxRetries = config.maxRetries
    this.baseBackoffMs = config.baseBackoffMs
  }

  async ensureRow(): Promise<void> {
    await this.pool.query(sql`
      INSERT INTO workos_event_poller_state (name)
      VALUES (${this.name})
      ON CONFLICT (name) DO NOTHING
    `)
  }

  async tryAcquire(now: Date = new Date()): Promise<{ lastEventId: string | null; lastEventAt: Date | null } | null> {
    const lockedUntil = new Date(now.getTime() + this.lockDurationMs)
    const clockDriftPadMs = 100
    this.runId = randomUUID()

    const result = await this.pool.query<PollerStateRow>(sql`
      UPDATE workos_event_poller_state
      SET
        locked_until = ${lockedUntil},
        lock_run_id = ${this.runId},
        updated_at = ${now}
      WHERE name = ${this.name}
        AND (retry_after IS NULL OR retry_after <= ${now})
        AND (locked_until IS NULL OR locked_until < ${new Date(now.getTime() - clockDriftPadMs)})
      RETURNING name, last_event_id, last_event_at, retry_count, retry_after
    `)

    if (result.rows.length === 0) {
      this.runId = null
      return null
    }

    const row = result.rows[0]
    return { lastEventId: row.last_event_id, lastEventAt: row.last_event_at }
  }

  async advance(lastEventId: string, lastEventAt: Date, now: Date = new Date()): Promise<void> {
    if (!this.runId) return
    await this.pool.query(sql`
      UPDATE workos_event_poller_state
      SET
        last_event_id = ${lastEventId},
        last_event_at = ${lastEventAt},
        retry_count = 0,
        retry_after = NULL,
        last_error = NULL,
        updated_at = ${now}
      WHERE name = ${this.name}
        AND lock_run_id = ${this.runId}
    `)
  }

  async stampBackfill(at: Date = new Date()): Promise<void> {
    await this.pool.query(sql`
      UPDATE workos_event_poller_state
      SET last_backfill_at = ${at}, updated_at = ${at}
      WHERE name = ${this.name}
    `)
  }

  async recordError(message: string, now: Date = new Date()): Promise<{ shouldRetry: boolean }> {
    if (!this.runId) return { shouldRetry: false }
    const runId = this.runId

    return withClient(this.pool, async (client) => {
      const current = await client.query<{ retry_count: number }>(sql`
        SELECT retry_count
        FROM workos_event_poller_state
        WHERE name = ${this.name} AND lock_run_id = ${runId}
      `)
      if (current.rows.length === 0) return { shouldRetry: false }

      const newRetryCount = current.rows[0].retry_count + 1
      if (newRetryCount > this.maxRetries) {
        await client.query(sql`
          UPDATE workos_event_poller_state
          SET retry_count = ${newRetryCount}, last_error = ${message}, updated_at = ${now}
          WHERE name = ${this.name} AND lock_run_id = ${runId}
        `)
        return { shouldRetry: false }
      }

      const backoffMs = calculateBackoffMs({ baseMs: this.baseBackoffMs, retryCount: newRetryCount })
      const retryAfter = new Date(now.getTime() + backoffMs)
      await client.query(sql`
        UPDATE workos_event_poller_state
        SET
          retry_count = ${newRetryCount},
          retry_after = ${retryAfter},
          last_error = ${message},
          updated_at = ${now}
        WHERE name = ${this.name} AND lock_run_id = ${runId}
      `)
      logger.warn(
        { name: this.name, retryCount: newRetryCount, retryAfter: retryAfter.toISOString() },
        "WorkOS event poller error, will retry after backoff"
      )
      return { shouldRetry: true }
    })
  }

  async release(): Promise<void> {
    if (!this.runId) return
    const runId = this.runId
    this.runId = null
    await this.pool.query(sql`
      UPDATE workos_event_poller_state
      SET locked_until = NULL, lock_run_id = NULL, updated_at = NOW()
      WHERE name = ${this.name} AND lock_run_id = ${runId}
    `)
  }

  startRefreshTimer(): void {
    if (this.refreshTimer) return
    this.refreshTimer = setInterval(() => {
      this.refreshLock().catch((err) => {
        logger.error({ err, name: this.name }, "Failed to refresh WorkOS event poller lock")
      })
    }, this.refreshIntervalMs)
  }

  stopRefreshTimer(): void {
    if (!this.refreshTimer) return
    clearInterval(this.refreshTimer)
    this.refreshTimer = null
  }

  private async refreshLock(): Promise<void> {
    if (!this.runId) return
    const runId = this.runId
    const now = new Date()
    const lockedUntil = new Date(now.getTime() + this.lockDurationMs)
    const result = await this.pool.query(sql`
      UPDATE workos_event_poller_state
      SET locked_until = ${lockedUntil}, updated_at = ${now}
      WHERE name = ${this.name} AND lock_run_id = ${runId}
    `)
    if (result.rowCount === 0) {
      if (this.runId !== runId) return
      this.runId = null
      this.stopRefreshTimer()
      throw new Error(`Lost WorkOS event poller lease for ${this.name}`)
    }
  }
}
