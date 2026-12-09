import type { Pool } from "pg"
import type { Server } from "socket.io"
import type { SyncHeartbeatPayload } from "@threahq/types"
import { Ticker } from "@threahq/backend-common"
import { logger } from "../../lib/logger"
import { SyncLogRepository } from "./repository"

export interface SyncHeartbeatWorkerConfig {
  intervalMs?: number
}

const DEFAULT_CONFIG = {
  intervalMs: 15_000,
}

const WORKSPACE_ROOM_PATTERN = /^ws:([^:]+)$/

export class SyncHeartbeatWorker {
  private readonly pool: Pool
  private readonly io: Server
  private readonly ticker: Ticker

  constructor(deps: { pool: Pool; io: Server }, config?: SyncHeartbeatWorkerConfig) {
    this.pool = deps.pool
    this.io = deps.io
    this.ticker = new Ticker({
      name: "sync-heartbeat",
      intervalMs: config?.intervalMs ?? DEFAULT_CONFIG.intervalMs,
      maxConcurrency: 1,
    })
  }

  start(): void {
    this.ticker.start(() => this.tickOnce())
    logger.info("SyncHeartbeatWorker started")
  }

  async stop(): Promise<void> {
    this.ticker.stop()
    await this.ticker.drain()
    logger.info("SyncHeartbeatWorker stopped")
  }

  async tickOnce(): Promise<void> {
    try {
      const workspaceIds: string[] = []
      for (const room of this.io.sockets.adapter.rooms.keys()) {
        const match = WORKSPACE_ROOM_PATTERN.exec(room)
        if (match) {
          workspaceIds.push(match[1])
        }
      }
      if (workspaceIds.length === 0) {
        return
      }

      const heads = await SyncLogRepository.getHeads(this.pool, workspaceIds)
      for (const workspaceId of workspaceIds) {
        const payload: SyncHeartbeatPayload = {
          workspaceId,
          head: (heads.get(workspaceId) ?? 0n).toString(),
        }
        this.io.local.to(`ws:${workspaceId}`).emit("sync:heartbeat", payload)
      }
    } catch (err) {
      logger.error({ err }, "sync heartbeat tick failed")
    }
  }
}
