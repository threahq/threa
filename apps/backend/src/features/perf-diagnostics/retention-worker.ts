import type { Pool } from "pg"
import { Ticker } from "@threahq/backend-common"
import { logger } from "../../lib/logger"
import { PerformanceCaptureRepository } from "./repository"

export interface PerfCaptureRetentionWorkerConfig {
  intervalMs?: number
  retentionMs?: number
  batchSize?: number
  maxBatchesPerRun?: number
}

const DEFAULT_CONFIG = {
  intervalMs: 3_600_000,
  retentionMs: 1_209_600_000,
  batchSize: 1_000,
  maxBatchesPerRun: 50,
}

export class PerfCaptureRetentionWorker {
  private readonly pool: Pool
  private readonly config: Required<PerfCaptureRetentionWorkerConfig>
  private readonly ticker: Ticker

  constructor(deps: { pool: Pool }, config?: PerfCaptureRetentionWorkerConfig) {
    this.pool = deps.pool
    this.config = {
      intervalMs: config?.intervalMs ?? DEFAULT_CONFIG.intervalMs,
      retentionMs: config?.retentionMs ?? DEFAULT_CONFIG.retentionMs,
      batchSize: config?.batchSize ?? DEFAULT_CONFIG.batchSize,
      maxBatchesPerRun: config?.maxBatchesPerRun ?? DEFAULT_CONFIG.maxBatchesPerRun,
    }
    if (!Number.isFinite(this.config.retentionMs) || this.config.retentionMs <= 0) {
      throw new Error(`retentionMs must be a positive duration, got ${this.config.retentionMs}`)
    }
    this.ticker = new Ticker({
      name: "perf-capture-retention",
      intervalMs: this.config.intervalMs,
      maxConcurrency: 1,
    })
  }

  start(): void {
    this.ticker.start(() => this.pruneOnce())
    logger.info({ ...this.config }, "PerfCaptureRetentionWorker started")
  }

  async stop(): Promise<void> {
    this.ticker.stop()
    await this.ticker.drain()
    logger.info("PerfCaptureRetentionWorker stopped")
  }

  async pruneOnce(): Promise<void> {
    try {
      const cutoff = new Date(Date.now() - this.config.retentionMs)
      let batches = 0
      let totalPruned = 0

      while (batches < this.config.maxBatchesPerRun) {
        const { deletedCount } = await PerformanceCaptureRepository.pruneOlderThan(this.pool, {
          cutoff,
          limit: this.config.batchSize,
        })
        totalPruned += deletedCount
        batches += 1

        if (deletedCount < this.config.batchSize) break
      }

      if (totalPruned > 0) {
        logger.info({ pruned: totalPruned, batches, cutoff }, "performance-capture retention pruned expired captures")
      }
    } catch (err) {
      logger.error({ err }, "performance-capture retention prune failed")
    }
  }
}
