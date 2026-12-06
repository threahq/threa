import type { Pool } from "pg"
import {
  AISpendDeniedError,
  type CostRecorder,
  type SpendAdmissionRequest,
  type SpendDecision,
  type SpendGate,
} from "@threahq/agent-runtime"
import { sql, type Querier } from "@threahq/backend-common"

const MICRO_USD_PER_USD = 1_000_000

const AISpendRepository = {
  async add(db: Querier, workspaceId: string, microUsd: number): Promise<void> {
    await db.query(sql`
      INSERT INTO ai_daily_spend (workspace_id, day, spent_micro_usd)
      VALUES (${workspaceId}, (NOW() AT TIME ZONE 'UTC')::date, ${microUsd})
      ON CONFLICT (workspace_id, day) DO UPDATE
        SET spent_micro_usd = ai_daily_spend.spent_micro_usd + EXCLUDED.spent_micro_usd, updated_at = NOW()
    `)
  },

  async spentToday(db: Querier, workspaceId: string): Promise<number> {
    const result = await db.query<{ spent_micro_usd: string }>(sql`
      SELECT spent_micro_usd FROM ai_daily_spend
      WHERE workspace_id = ${workspaceId} AND day = (NOW() AT TIME ZONE 'UTC')::date
    `)
    return Number(result.rows[0]?.spent_micro_usd ?? 0)
  },
}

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
