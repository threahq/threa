import type { Pool } from "pg"
import { Ticker } from "@threahq/backend-common"
import { logger } from "../../lib/logger"
import { SyncLogRepository } from "./repository"

export interface SyncLogRetentionWorkerConfig {
  intervalMs?: number
  retentionMs?: number
  minKeep?: number
  batchSize?: number
  maxBatchesPerRun?: number
}

const DEFAULT_CONFIG = {
  intervalMs: 3_600_000,
  retentionMs: 2_592_000_000,
  minKeep: 2_000,
  batchSize: 5_000,
  maxBatchesPerRun: 50,
}

export class SyncLogRetentionWorker {
  private readonly pool: Pool
  private readonly config: Required<SyncLogRetentionWorkerConfig>
  private readonly ticker: Ticker

  constructor(deps: { pool: Pool }, config?: SyncLogRetentionWorkerConfig) {
    this.pool = deps.pool
    this.config = {
      intervalMs: config?.intervalMs ?? DEFAULT_CONFIG.intervalMs,
      retentionMs: config?.retentionMs ?? DEFAULT_CONFIG.retentionMs,
      minKeep: config?.minKeep ?? DEFAULT_CONFIG.minKeep,
      batchSize: config?.batchSize ?? DEFAULT_CONFIG.batchSize,
      maxBatchesPerRun: config?.maxBatchesPerRun ?? DEFAULT_CONFIG.maxBatchesPerRun,
    }
    this.ticker = new Ticker({
      name: "sync-log-retention",
      intervalMs: this.config.intervalMs,
      maxConcurrency: 1,
    })
  }

  start(): void {
    this.ticker.start(() => this.pruneOnce())
    logger.info({ ...this.config }, "SyncLogRetentionWorker started")
  }

  async stop(): Promise<void> {
    this.ticker.stop()
    await this.ticker.drain()
    logger.info("SyncLogRetentionWorker stopped")
  }

  async pruneOnce(): Promise<void> {
    try {
      const cutoff = new Date(Date.now() - this.config.retentionMs)
      let batches = 0
      let totalPruned = 0
      const workspacesTouched = new Set<string>()

      while (batches < this.config.maxBatchesPerRun) {
        const { prunedThrough, deletedCount } = await SyncLogRepository.pruneExpiredEntries(this.pool, {
          cutoff,
          minKeep: this.config.minKeep,
          limit: this.config.batchSize,
        })

        for (const workspaceId of prunedThrough.keys()) {
          workspacesTouched.add(workspaceId)
        }
        totalPruned += deletedCount
        batches += 1

        if (deletedCount < this.config.batchSize) {
          break
        }
      }

      if (totalPruned > 0) {
        logger.info(
          { pruned: totalPruned, workspaces: workspacesTouched.size, batches, cutoff },
          "sync-log retention pruned expired entries"
        )
      }
    } catch (err) {
      logger.error({ err }, "sync-log retention prune failed")
    }
  }
}
