import type { Querier } from "../db/index"
import type { QueueClaim } from "./repository"

export const SYSTEM_JOB_WORKSPACE_ID = "system"

export type QueueJobMap<M> = { [Q in keyof M]: { workspaceId: string } }

export interface Job<T = unknown> {
  id: string
  name: string
  data: T
  attempt?: number
  maxAttempts?: number
  claim?: QueueClaim
}

export type JobHandler<T> = (job: Job<T>) => Promise<void>

export interface QueueMessageMeta {
  failedCount: number
  insertedAt: Date
  workspaceId: string
}

export type OnDLQHook<T> = (querier: Querier, job: Job<T>, error: Error, meta: QueueMessageMeta) => Promise<void>

export interface HandlerHooks<T> {
  onDLQ?: OnDLQHook<T>
}

export const QueueTiers = {
  INTERACTIVE: "interactive",
  LIGHT: "light",
  HEAVY: "heavy",
} as const

export type QueueTier = (typeof QueueTiers)[keyof typeof QueueTiers]

export const QueueFairness = {
  NONE: "none",
  WORKSPACE: "workspace",
} as const

export type QueueFairnessMode = (typeof QueueFairness)[keyof typeof QueueFairness]

export interface HandlerOptions<T> {
  hooks?: HandlerHooks<T>
  tier?: QueueTier
  fairness?: QueueFairnessMode
  maxRetries?: number
  privateLogs?: boolean
}
