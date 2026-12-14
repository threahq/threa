import type { Pool } from "pg"
import { DebounceWithMaxWait } from "../debounce"
import { logger } from "../logger"
import { CursorLock, ensureListenerFromLatest, type ProcessResult } from "./cursor-lock"
import type { OutboxHandler } from "./dispatcher"
import { OutboxRepository, withOutboxEventScope, type OutboxEvent } from "./repository"

export interface DebouncedOutboxHandlerConfig {
  batchSize?: number
  debounceMs?: number
  maxWaitMs?: number
  lockDurationMs?: number
  refreshIntervalMs?: number
  maxRetries?: number
  baseBackoffMs?: number
}

class PartialBatchError extends Error {
  constructor(
    cause: unknown,
    readonly processedIds: bigint[]
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
  }
}

const DEFAULT_CONFIG = {
  batchSize: 100,
  debounceMs: 50,
  maxWaitMs: 200,
  lockDurationMs: 10_000,
  refreshIntervalMs: 5_000,
  maxRetries: 5,
  baseBackoffMs: 1_000,
}

export abstract class DebouncedOutboxHandler<E extends { id: bigint } = OutboxEvent> implements OutboxHandler {
  readonly listenerId: string

  protected readonly db: Pool
  protected readonly batchSize: number
  private readonly cursorLock: CursorLock
  private readonly debouncer: DebounceWithMaxWait
  private stopped = false
  private running: Promise<void> | null = null

  constructor(db: Pool, opts: { listenerId: string } & DebouncedOutboxHandlerConfig) {
    this.db = db
    this.listenerId = opts.listenerId
    this.batchSize = opts.batchSize ?? DEFAULT_CONFIG.batchSize

    this.cursorLock = new CursorLock({
      pool: db,
      listenerId: this.listenerId,
      lockDurationMs: opts.lockDurationMs ?? DEFAULT_CONFIG.lockDurationMs,
      refreshIntervalMs: opts.refreshIntervalMs ?? DEFAULT_CONFIG.refreshIntervalMs,
      maxRetries: opts.maxRetries ?? DEFAULT_CONFIG.maxRetries,
      baseBackoffMs: opts.baseBackoffMs ?? DEFAULT_CONFIG.baseBackoffMs,
      batchSize: this.batchSize,
    })

    this.debouncer = new DebounceWithMaxWait(
      () => {
        const run = this.processEvents()
        this.running = run
        return run.finally(() => {
          this.running = null
        })
      },
      opts.debounceMs ?? DEFAULT_CONFIG.debounceMs,
      opts.maxWaitMs ?? DEFAULT_CONFIG.maxWaitMs,
      (err) => logger.error({ err, listenerId: this.listenerId }, "DebouncedOutboxHandler debouncer error")
    )
  }

  async ensureListener(): Promise<void> {
    await ensureListenerFromLatest(this.db, this.listenerId)
  }

  handle(): void {
    if (this.stopped) return
    this.debouncer.trigger()
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.debouncer.cancel()
    // INV-11-allow: the debouncer logs a failed run, stopping only waits for it to end
    await this.running?.catch(() => {})
  }

  protected async processEvents(): Promise<void> {
    await this.cursorLock.run(async (cursor, processedIds): Promise<ProcessResult> => {
      const events = (await OutboxRepository.fetchAfterId(
        this.db,
        cursor,
        this.batchSize,
        processedIds
      )) as unknown as E[]

      if (events.length === 0) {
        return { status: "no_events" }
      }

      try {
        const seen = await this.processBatch(events)
        return { status: "processed", processedIds: seen }
      } catch (err) {
        const original = err instanceof PartialBatchError ? err.cause : err
        const error = original instanceof Error ? original : new Error(String(original))
        return err instanceof PartialBatchError && err.processedIds.length > 0
          ? { status: "error", error, processedIds: err.processedIds }
          : { status: "error", error }
      }
    })
  }

  protected async processBatch(events: E[]): Promise<bigint[]> {
    const seen: bigint[] = []
    try {
      for (const event of events) {
        await withOutboxEventScope(event, () => this.processEvent(event))
        seen.push(event.id)
      }
      return seen
    } catch (error) {
      throw new PartialBatchError(error, seen)
    }
  }

  protected abstract processEvent(event: E): Promise<void>
}
