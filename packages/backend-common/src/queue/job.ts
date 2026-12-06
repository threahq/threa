import type { Querier } from "../db/index"
import type { QueueClaim } from "./repository"

/**
 * A host's queue-name → job-data map. Every job carries the workspace it
 * belongs to: the manager shards tokens on it and rejects a payload without it.
 */
export type QueueJobMap<M> = { [Q in keyof M]: { workspaceId: string } }

export interface Job<T = unknown> {
  id: string
  name: string
  data: T
  /**
   * Zero-based count of prior failed attempts (`failedCount`) for this message —
   * 0 on the first run. Set by the queue manager on dispatch. A handler that wants
   * to distinguish "will retry" from "last chance" combines this with
   * {@link maxAttempts}: the message goes to the DLQ when `attempt + 1 >= maxAttempts`.
   * Absent only on synthetic jobs constructed outside the dispatch loop (e.g. the
   * onDLQ hook), where the retry budget is already spent.
   */
  attempt?: number
  /** Retry budget for this queue (manager-wide default or per-queue override). */
  maxAttempts?: number
  /** The claim this run holds on its message. Set by the queue manager on dispatch; absent on the onDLQ hook's job. */
  claim?: QueueClaim
}

/** Returns void on success, throws on error. */
export type JobHandler<T> = (job: Job<T>) => Promise<void>

/** Metadata about the queue message, available to DLQ hooks. */
export interface QueueMessageMeta {
  /** How many times the message failed before going to DLQ */
  failedCount: number
  /** When the message was originally enqueued */
  insertedAt: Date
  /** Workspace the message belongs to */
  workspaceId: string
}

/**
 * Hook called when a message is moved to DLQ.
 *
 * Runs in a savepoint within the DLQ transaction:
 * - Hook writes only persist if the DLQ move commits
 * - If the hook throws, only the hook's changes are rolled back
 * - The DLQ move still commits (hook failure doesn't brick the queue)
 *
 * Hooks should be idempotent since they may be retried on transient failures.
 */
export type OnDLQHook<T> = (querier: Querier, job: Job<T>, error: Error, meta: QueueMessageMeta) => Promise<void>

export interface HandlerHooks<T> {
  /** Called when message is moved to DLQ after exhausting retries */
  onDLQ?: OnDLQHook<T>
}

/**
 * Tiers group queues by how they share a concurrency budget.
 *
 * - `interactive` — user-facing work that should run as soon as possible
 *   (persona.agent responses, slash commands). Highest default parallelism.
 * - `light` — fast background jobs that don't block on LLMs or large IO
 *   (naming, embeddings, link previews, avatar processing). High parallelism.
 * - `heavy` — slow, IO-bound or CPU-bound jobs (PDF/doc/image processing,
 *   batched memo extraction). Capped low so they can't monopolize DB pool
 *   connections or the event loop while interactive work is waiting.
 */
export const QueueTiers = {
  INTERACTIVE: "interactive",
  LIGHT: "light",
  HEAVY: "heavy",
} as const

export type QueueTier = (typeof QueueTiers)[keyof typeof QueueTiers]

/**
 * Fairness policy for token leasing.
 *
 * - `none` — allows multiple concurrent tokens per `(queue_name, workspace_id)`
 *   pair, so a single workspace can use the full tier budget for that queue.
 *   Correct default because region-level sharding already isolates tenants.
 * - `workspace` — tokens lease one per `(queue_name, workspace_id)` pair,
 *   preventing one workspace from starving others on the same instance.
 *   Use for queues that could be abused by a single workspace.
 */
export const QueueFairness = {
  NONE: "none",
  WORKSPACE: "workspace",
} as const

export type QueueFairnessMode = (typeof QueueFairness)[keyof typeof QueueFairness]

export interface HandlerOptions<T> {
  hooks?: HandlerHooks<T>
  /** Tier controlling which concurrency budget this queue draws from. */
  tier?: QueueTier
  /** Fairness policy for leasing tokens (default: none). */
  fairness?: QueueFairnessMode
  /**
   * Per-queue retry budget before a failing job moves to the DLQ, overriding
   * the manager-wide default. Raise it for queues whose failures are expected
   * to heal on their own — e.g. an enclave turn parked until the owner's
   * client revives a stale key wrap — where the default budget (~8s of
   * exponential backoff) gives the healer no time to act.
   */
  maxRetries?: number
  /**
   * Job ids and handler errors of this queue carry identifiers that must never
   * reach shipped logs. Its lifecycle logs keep only the queue name, counts and
   * a bounded error code; the queue row keeps the id and full error
   * (`last_error`, DLQ) for first-party diagnosis.
   */
  privateLogs?: boolean
}
