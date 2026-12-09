import type { Pool } from "pg"
import { AgentSessionMetricsRepository } from "./session-metrics-repository"
import { agentSessionsActive, agentSessionDuration } from "../../lib/observability"
import { logger } from "../../lib/logger"

/**
 * Periodic collector for agent session metrics.
 *
 * Queries the database every 30s to update:
 * - agentSessionsActive: Gauge of sessions by workspace and status
 * - agentSessionDuration: Histogram of completed session durations
 */
export class AgentSessionMetricsCollector {
  private readonly pool: Pool
  private readonly intervalMs: number
  private intervalId: NodeJS.Timeout | null = null
  private lastCollectedAt: Date | null = null

  constructor(pool: Pool, options?: { intervalMs?: number }) {
    this.pool = pool
    this.intervalMs = options?.intervalMs ?? 30000
  }

  start(): void {
    if (this.intervalId) {
      return
    }

    this.collect().catch((err) => logger.error({ err }, "Initial agent session metrics collection failed"))
    this.intervalId = setInterval(() => {
      this.collect().catch((err) => logger.error({ err }, "Agent session metrics collection failed"))
    }, this.intervalMs)

    logger.info({ intervalMs: this.intervalMs }, "Agent session metrics collector started")
  }

  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId)
      this.intervalId = null
      logger.info("Agent session metrics collector stopped")
    }
  }

  private async collect(): Promise<void> {
    const now = new Date()

    // Reset gauge before updating (to handle sessions that no longer exist)
    agentSessionsActive.reset()

    const counts = await AgentSessionMetricsRepository.countRecentByWorkspaceAndStatus(this.pool)

    for (const row of counts) {
      agentSessionsActive.set({ workspace_id: row.workspace_id, status: row.status }, parseInt(row.count, 10))
    }

    if (this.lastCollectedAt) {
      const completed = await AgentSessionMetricsRepository.listCompletedSince(this.pool, this.lastCollectedAt)

      for (const row of completed) {
        agentSessionDuration.observe(
          { workspace_id: row.workspace_id, status: row.status },
          parseFloat(row.duration_seconds)
        )
      }
    }

    this.lastCollectedAt = now
  }
}
