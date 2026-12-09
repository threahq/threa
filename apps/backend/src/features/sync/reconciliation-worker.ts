import type { Pool } from "pg"
import type { Server } from "socket.io"
import { Ticker } from "@threahq/backend-common"
import { logger } from "../../lib/logger"
import { resolveAudiences, emitToGroups, SYNC_LOG_EXCLUDED_EVENT_TYPES, type OutboxEvent } from "../../lib/outbox"
import { SyncLogRepository, type SyncLogEntryInput } from "./repository"
import { appendToSyncLog } from "./service"

export interface SyncLogReconciliationWorkerConfig {
  intervalMs?: number
  delayMs?: number
  batchSize?: number
  maxBatchesPerRun?: number
}

const DEFAULT_CONFIG = {
  intervalMs: 30_000,
  delayMs: 15_000,
  batchSize: 500,
  maxBatchesPerRun: 10,
}

export class SyncLogReconciliationWorker {
  private readonly pool: Pool
  private readonly io: Server
  private readonly config: Required<SyncLogReconciliationWorkerConfig>
  private readonly ticker: Ticker

  constructor(deps: { pool: Pool; io: Server }, config?: SyncLogReconciliationWorkerConfig) {
    this.pool = deps.pool
    this.io = deps.io
    this.config = {
      intervalMs: config?.intervalMs ?? DEFAULT_CONFIG.intervalMs,
      delayMs: config?.delayMs ?? DEFAULT_CONFIG.delayMs,
      batchSize: config?.batchSize ?? DEFAULT_CONFIG.batchSize,
      maxBatchesPerRun: config?.maxBatchesPerRun ?? DEFAULT_CONFIG.maxBatchesPerRun,
    }
    this.ticker = new Ticker({
      name: "sync-log-reconciliation",
      intervalMs: this.config.intervalMs,
      maxConcurrency: 1,
    })
  }

  async start(): Promise<void> {
    await SyncLogRepository.ensureSweepState(this.pool)
    this.ticker.start(() => this.sweepOnce())
    logger.info({ ...this.config }, "SyncLogReconciliationWorker started")
  }

  async stop(): Promise<void> {
    this.ticker.stop()
    await this.ticker.drain()
    logger.info("SyncLogReconciliationWorker stopped")
  }

  async sweepOnce(): Promise<void> {
    try {
      const sweptUntil = await SyncLogRepository.getSweptUntil(this.pool)
      if (!sweptUntil) {
        logger.error("sync_log_sweep_state row missing; skipping sweep")
        return
      }

      const cutoff = await SyncLogRepository.getFrozenCutoff(this.pool, this.config.delayMs)
      if (cutoff <= sweptUntil) {
        return
      }

      let batches = 0
      let exhausted = false
      while (batches < this.config.maxBatchesPerRun) {
        const stragglers = await SyncLogRepository.listUnsequencedOutboxEvents(this.pool, {
          since: sweptUntil,
          until: cutoff,
          limit: this.config.batchSize,
          excludeEventTypes: SYNC_LOG_EXCLUDED_EVENT_TYPES,
        })

        await this.rescue(stragglers)

        batches += 1
        if (stragglers.length < this.config.batchSize) {
          exhausted = true
          break
        }
      }

      if (exhausted) {
        await SyncLogRepository.advanceSweptUntil(this.pool, cutoff)
      }
    } catch (err) {
      logger.error({ err }, "sync-log reconciliation sweep failed")
    }
  }

  private async rescue(
    stragglers: Array<{ id: bigint; eventType: string; payload: unknown; createdAt: Date }>
  ): Promise<void> {
    if (stragglers.length === 0) {
      return
    }

    const byWorkspace = new Map<string, Array<{ event: OutboxEvent; entry: SyncLogEntryInput }>>()
    const events = stragglers.map(
      (straggler) =>
        ({
          id: straggler.id,
          eventType: straggler.eventType,
          payload: straggler.payload,
          createdAt: straggler.createdAt,
        }) as OutboxEvent
    )
    for (const { event, groups } of await resolveAudiences(this.pool, events)) {
      if (groups === null || groups.length === 0) {
        continue
      }
      const { workspaceId } = event.payload
      if (typeof workspaceId !== "string" || workspaceId.length === 0) {
        continue
      }
      let entries = byWorkspace.get(workspaceId)
      if (!entries) {
        entries = []
        byWorkspace.set(workspaceId, entries)
      }
      entries.push({
        event,
        entry: { outboxEventId: event.id, eventType: event.eventType, groups, payload: event.payload },
      })
    }

    for (const [workspaceId, entries] of byWorkspace) {
      const logged = await appendToSyncLog(
        this.pool,
        workspaceId,
        entries.map((e) => e.entry)
      )
      for (const { event, entry } of entries) {
        const record = logged.get(event.id)
        emitToGroups(this.io, event, record?.groups ?? entry.groups, record?.syncId)
      }

      logger.warn(
        {
          workspaceId,
          count: entries.length,
          outboxEventIds: entries.map((e) => e.event.id.toString()),
        },
        "sync-log sweep rescued unsequenced outbox events — the dispatcher missed these"
      )
    }
  }
}
