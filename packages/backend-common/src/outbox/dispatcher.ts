import { Pool, PoolClient } from "pg"
import { sql } from "../db/index"
import { withSystemScope } from "../db/db-scope"
import { OUTBOX_CHANNEL } from "./repository"
import { logger } from "../logger"

export interface OutboxHandler {
  readonly listenerId: string
  handle(): void
}

export interface OutboxDispatcherConfig {
  listenPool: Pool
  outboxPool: Pool
  fallbackPollMs?: number
  keepaliveMs?: number
}

const DEFAULT_CONFIG = {
  fallbackPollMs: 2000,
  keepaliveMs: 30000,
}

export class OutboxDispatcher {
  private listenPool: Pool
  private outboxPool: Pool
  private fallbackPollMs: number
  private keepaliveMs: number

  private handlers: OutboxHandler[] = []
  private running: boolean = false
  private startPromise: Promise<void> | null = null
  private listenClient: PoolClient | null = null
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null

  constructor(config: OutboxDispatcherConfig) {
    this.listenPool = config.listenPool
    this.outboxPool = config.outboxPool
    this.fallbackPollMs = config.fallbackPollMs ?? DEFAULT_CONFIG.fallbackPollMs
    this.keepaliveMs = config.keepaliveMs ?? DEFAULT_CONFIG.keepaliveMs
  }

  register(handler: OutboxHandler): void {
    if (this.running) {
      throw new Error("Cannot register handlers after dispatcher has started")
    }
    this.handlers.push(handler)
    logger.debug({ listenerId: handler.listenerId }, "Registered outbox handler")
  }

  async start(): Promise<void> {
    if (this.running) return

    if (this.startPromise) {
      return this.startPromise
    }

    this.startPromise = this.doStart()

    try {
      await this.startPromise
    } finally {
      this.startPromise = null
    }
  }

  private async doStart(): Promise<void> {
    if (this.handlers.length === 0) {
      logger.warn("OutboxDispatcher starting with no handlers registered")
    }

    try {
      await this.setupListener()
      this.startFallbackPoll()
      this.running = true

      logger.info(
        {
          handlerCount: this.handlers.length,
          handlers: this.handlers.map((h) => h.listenerId),
          fallbackPollMs: this.fallbackPollMs,
        },
        "OutboxDispatcher started"
      )
    } catch (err) {
      this.cleanup()
      throw err
    }
  }

  async stop(): Promise<void> {
    this.running = false

    if (this.listenClient) {
      try {
        await this.listenClient.query(`UNLISTEN ${OUTBOX_CHANNEL}`)
      } catch {
        // INV-11-allow: cleanup releases the listen client whether or not UNLISTEN landed
      }
    }

    this.cleanup()
    logger.info("OutboxDispatcher stopped")
  }

  private cleanup(): void {
    if (this.fallbackTimer) {
      clearTimeout(this.fallbackTimer)
      this.fallbackTimer = null
    }

    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer)
      this.keepaliveTimer = null
    }

    if (this.listenClient) {
      try {
        this.listenClient.release()
      } catch {}
      this.listenClient = null
    }
  }

  private async setupListener(): Promise<void> {
    try {
      this.listenClient = await this.listenPool.connect()

      this.listenClient.on("notification", () => {
        this.notifyHandlers()
      })

      this.listenClient.on("error", (err: Error) => {
        if (!this.running) return
        logger.error({ err }, "LISTEN client error, reconnecting...")
        this.reconnectListener()
      })

      await this.listenClient.query(`LISTEN ${OUTBOX_CHANNEL}`)
      this.startKeepalive()
      logger.debug("LISTEN connection established")
    } catch (err) {
      logger.error({ err }, "Failed to setup LISTEN connection")
      this.scheduleReconnect()
    }
  }

  private startKeepalive(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer)
    }

    this.keepaliveTimer = setInterval(async () => {
      if (!this.listenClient || !this.running) return

      try {
        await this.listenClient.query("SELECT 1")
      } catch (err) {
        logger.debug({ err }, "Keepalive query failed")
      }
    }, this.keepaliveMs)
  }

  private reconnectListener(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer)
      this.keepaliveTimer = null
    }

    if (this.listenClient) {
      try {
        this.listenClient.release()
      } catch {}
      this.listenClient = null
    }

    this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (!this.running) return

    setTimeout(() => {
      if (this.running) {
        this.setupListener()
      }
    }, 1000)
  }

  private startFallbackPoll(): void {
    this.fallbackTimer = setTimeout(() => {
      void this.pollFallback()
    }, this.fallbackPollMs)
  }

  private async pollFallback(): Promise<void> {
    if (!this.running) return

    try {
      const listenerIds = await this.listenersWithPendingWork()
      if (this.running) this.notifyHandlers(listenerIds)
    } catch (err) {
      logger.warn({ err }, "Outbox fallback poll failed")
      if (this.running) this.notifyHandlers()
    } finally {
      if (this.running) this.startFallbackPoll()
    }
  }

  private async listenersWithPendingWork(): Promise<Set<string>> {
    const listenerIds = this.handlers.map((handler) => handler.listenerId)
    const result = await withSystemScope(() =>
      this.outboxPool.query<{ listener_id: string }>(sql`
        SELECT l.listener_id
        FROM outbox_listeners l
        WHERE l.listener_id = ANY(${listenerIds}::text[])
          AND (l.locked_until IS NULL OR l.locked_until <= NOW())
          AND (l.retry_after IS NULL OR l.retry_after <= NOW())
          AND (
            l.processed_ids <> '{}'::jsonb
            OR l.last_processed_id < (SELECT COALESCE(MAX(id), 0) FROM outbox)
          )
      `)
    )
    return new Set(result.rows.map((row) => row.listener_id))
  }

  private notifyHandlers(listenerIds?: ReadonlySet<string>): void {
    for (const handler of this.handlers) {
      if (listenerIds && !listenerIds.has(handler.listenerId)) continue
      try {
        handler.handle()
      } catch (err) {
        logger.error({ err, listenerId: handler.listenerId }, "Handler.handle() threw synchronously")
      }
    }
  }
}
