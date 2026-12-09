import type { Pool } from "pg"
import { logger, Ticker } from "@threahq/backend-common"
import {
  GITHUB_WEBHOOK_RETENTION_DAYS,
  GITHUB_WEBHOOK_SWEEP_BATCH_SIZE,
  GITHUB_WEBHOOK_SWEEP_INTERVAL_MS,
} from "./constants"
import { GithubWebhookDeliveryRepository } from "./repository"

interface Dependencies {
  pool: Pool
  retentionDays?: number
  batchSize?: number
}

export class GithubWebhookRetentionSweeper {
  private readonly pool: Pool
  private readonly retentionDays: number
  private readonly batchSize: number
  private readonly ticker: Ticker

  constructor({ pool, retentionDays, batchSize }: Dependencies) {
    this.pool = pool
    this.retentionDays = retentionDays ?? GITHUB_WEBHOOK_RETENTION_DAYS
    this.batchSize = batchSize ?? GITHUB_WEBHOOK_SWEEP_BATCH_SIZE
    this.ticker = new Ticker({
      name: "github-webhook-retention",
      intervalMs: GITHUB_WEBHOOK_SWEEP_INTERVAL_MS,
      maxConcurrency: 1,
    })
  }

  start(): void {
    this.ticker.start(() => this.sweep().then(() => {}))
  }

  async stop(): Promise<void> {
    this.ticker.stop()
    await this.ticker.drain()
  }

  async sweep(): Promise<number> {
    const cutoff = new Date(Date.now() - this.retentionDays * 24 * 60 * 60 * 1000)
    let total = 0
    for (;;) {
      const deleted = await GithubWebhookDeliveryRepository.deleteOlderThanBatch(this.pool, cutoff, this.batchSize)
      total += deleted
      if (deleted < this.batchSize) break
    }
    if (total > 0) {
      logger.info({ deleted: total, retentionDays: this.retentionDays }, "Swept expired GitHub webhook deliveries")
    }
    return total
  }
}
