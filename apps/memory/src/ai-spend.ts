import type { Pool } from "pg"
import {
  AISpendDeniedError,
  type CostRecorder,
  type SpendAdmissionRequest,
  type SpendDecision,
  type SpendGate,
} from "@threahq/agent-runtime"
import { AISpendRepository } from "./ai-spend-repository"

const MICRO_USD_PER_USD = 1_000_000

/** Adds each provider call's reported cost to its workspace's UTC day. */
export class DailySpendRecorder implements CostRecorder {
  constructor(private readonly pool: Pool) {}

  async recordUsage(params: Parameters<CostRecorder["recordUsage"]>[0]): Promise<void> {
    const microUsd = Math.round((params.usage.cost ?? 0) * MICRO_USD_PER_USD)
    if (microUsd <= 0) return
    await AISpendRepository.add(this.pool, params.workspaceId, microUsd)
  }
}

/**
 * Denies a workspace's calls once its spend for the UTC day reaches the budget. Calls already in flight finish and
 * are recorded, so a day can end slightly over.
 */
export class DailyBudgetGate implements SpendGate {
  constructor(private readonly deps: { pool: Pool; budgetMicroUsd: number }) {}

  async admit(request: SpendAdmissionRequest): Promise<SpendDecision> {
    const spent = await AISpendRepository.spentToday(this.deps.pool, request.workspaceId)
    return spent >= this.deps.budgetMicroUsd ? { allowed: false, reason: "workspace_limit" } : { allowed: true }
  }
}

/** A job denied by the budget waits for the next UTC day, when the budget resets, instead of spending its retries. */
export function deferSpendDeniedToNextUtcDay(error: Error, now: Date = new Date()): number | null {
  if (!(error instanceof AISpendDeniedError)) return null
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()
}
