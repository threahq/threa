import type { Pool } from "pg"
import { Ticker } from "../ticker"
import { logger } from "../logger"
import type { QueueDepthMetrics } from "./metrics"
import { QueueRepository } from "./repository"

export interface QueueDepthSamplerConfig {
  intervalMs?: number
}

const DEFAULT_CONFIG = {
  intervalMs: 15_000,
}

export class QueueDepthSampler {
  private readonly pool: Pool
  private readonly metrics: QueueDepthMetrics
  private readonly config: Required<QueueDepthSamplerConfig>
  private readonly ticker: Ticker
  private readonly knownQueues = new Set<string>()

  constructor(deps: { pool: Pool; metrics: QueueDepthMetrics }, config?: QueueDepthSamplerConfig) {
    this.pool = deps.pool
    this.metrics = deps.metrics
    this.config = {
      intervalMs: config?.intervalMs ?? DEFAULT_CONFIG.intervalMs,
    }
    this.ticker = new Ticker({
      name: "queue-depth-sampler",
      intervalMs: this.config.intervalMs,
      maxConcurrency: 1,
    })
  }

  start(): void {
    this.ticker.start(() => this.sampleOnce())
    logger.info({ ...this.config }, "QueueDepthSampler started")
  }

  async stop(): Promise<void> {
    this.ticker.stop()
    await this.ticker.drain()
    logger.info("QueueDepthSampler stopped")
  }

  async sampleOnce(): Promise<void> {
    try {
      const rows = await QueueRepository.depthByQueue(this.pool)
      const now = Date.now()
      const seen = new Set<string>()

      for (const row of rows) {
        seen.add(row.queueName)
        this.knownQueues.add(row.queueName)
        this.metrics.pending.set({ queue: row.queueName }, row.pending)
        this.metrics.dlq.set({ queue: row.queueName }, row.dlq)
        this.metrics.oldestPendingAgeSeconds.set(
          { queue: row.queueName },
          row.oldestPendingAt ? Math.max(0, (now - row.oldestPendingAt.getTime()) / 1000) : 0
        )
      }

      // A drained queue stops producing a row entirely; without this its last
      // non-zero sample would sit in the registry forever.
      for (const queue of this.knownQueues) {
        if (seen.has(queue)) continue
        this.metrics.pending.set({ queue }, 0)
        this.metrics.dlq.set({ queue }, 0)
        this.metrics.oldestPendingAgeSeconds.set({ queue }, 0)
      }
    } catch (err) {
      // Absence beats staleness: a replica that cannot sample must not keep
      // serving its last values — max() across replicas would pin the fleet
      // panel at this replica's stale reading.
      this.metrics.pending.reset()
      this.metrics.dlq.reset()
      this.metrics.oldestPendingAgeSeconds.reset()
      this.knownQueues.clear()
      logger.error({ err }, "queue depth sample failed")
    }
  }
}
