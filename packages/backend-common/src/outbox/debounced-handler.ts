import type { Pool } from "pg"
import { DebounceWithMaxWait } from "../debounce"
import { logger } from "../logger"
import { CursorLock, ensureListenerFromLatest, type ProcessResult } from "./cursor-lock"
import type { OutboxHandler } from "./dispatcher"
import { OutboxRepository, type OutboxEvent } from "./repository"

/**
 * Tunables shared by every debounced outbox handler. All optional — omitted
 * fields fall back to the canonical defaults below.
 */
export interface DebouncedOutboxHandlerConfig {
  batchSize?: number
  debounceMs?: number
  maxWaitMs?: number
  lockDurationMs?: number
  refreshIntervalMs?: number
  maxRetries?: number
  baseBackoffMs?: number
}

/**
 * Canonical tunables shared by every feature outbox handler. Handlers that
 * need different values pass overrides in super() rather than redefining the
 * whole block.
 */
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

/**
 * Base class for outbox handlers that debounce notifications and process
 * events one batch at a time under a {@link CursorLock}.
 *
 * It owns the scaffolding every feature handler shares:
 * - canonical {@link DEFAULT_CONFIG} merged with per-handler overrides,
 * - {@link CursorLock} + {@link DebounceWithMaxWait} construction,
 * - `ensureListener()` / `handle()` wiring,
 * - the `processEvents()` batch loop with seen-tracking and the
 *   partial-progress error path.
 *
 * Subclasses implement {@link processEvent} with their event-dispatch and
 * domain logic. The base catches per-batch errors and returns them with the
 * ids processed so far, so an event that throws mid-batch retries without
 * losing the events already handled.
 *
 * `processEvents` is `protected` (not private) so a rare handler that needs a
 * different batch shape (pre-filtering, batch-level grouping) can override it
 * while still reusing the construction and wiring above.
 *
 * `E` is the host's typed view of an outbox row. Rows are read untyped and
 * handed over as `E` unchecked, the same trust the host's own typed outbox
 * repository places in what it wrote.
 */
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

  /** Drops a pending batch and waits out a running one, so nothing queries the pool once the host closes it. */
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
        await this.processEvent(event)
        seen.push(event.id)
      }
      return seen
    } catch (error) {
      throw new PartialBatchError(error, seen)
    }
  }

  /**
   * Handle a single outbox event. Implementations filter on `event.eventType`
   * and skip-and-return for events they don't care about; the base marks every
   * event as processed once this resolves. Throwing aborts the batch at this
   * event — the events already processed are persisted, this one and the rest
   * are retried.
   */
  protected abstract processEvent(event: E): Promise<void>
}
