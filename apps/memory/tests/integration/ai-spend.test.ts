import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import { sql } from "@threahq/backend-common"
import { MemoryJobQueues, StubBoundaryExtractor } from "@threahq/memory"
import { DailyBudgetGate, DailySpendRecorder, deferSpendDeniedToNextUtcDay } from "../../src/ai-spend"
import { createAIParts, createStubAIParts } from "../../src/main-deps"
import { startMemoryTestApp, type MemoryTestApp } from "../app"
import { author, container, message } from "../ingest-ops"

const BUDGET_MICRO_USD = 1_000_000
const POLL_MS = 25
const POLL_TIMEOUT_MS = 10_000
const QUIET_GATES_PASSED_MS = 2 * 60 * 60 * 1000

const usage = (workspaceId: string, cost: number) => ({
  workspaceId,
  functionId: "boundary-extraction",
  model: "openai/gpt-6-luna",
  provider: "openrouter",
  origin: "system" as const,
  usage: { cost },
})

async function until<T>(read: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + POLL_TIMEOUT_MS
  for (;;) {
    const value = await read()
    if (value !== null) return value
    if (Date.now() > deadline) throw new Error("Condition not met in time")
    await Bun.sleep(POLL_MS)
  }
}

describe("AI daily spend cap", () => {
  let app: MemoryTestApp
  let gate: DailyBudgetGate
  let recorder: DailySpendRecorder

  beforeAll(async () => {
    const stubExtractor = new StubBoundaryExtractor()
    app = await startMemoryTestApp("ai_spend", {
      now: () => new Date(Date.now() + QUIET_GATES_PASSED_MS),
      ai: createStubAIParts({
        boundaryExtractor: {
          extract: async (context) => {
            const request = { workspaceId: context.workspaceId, functionId: "boundary-extraction" }
            const decision = await gate.admit(request)
            if (!decision.allowed) throw new AISpendDeniedError(request, decision.reason)
            return stubExtractor.extract(context)
          },
          splitConversation: (context) => stubExtractor.splitConversation(context),
        },
      }),
    })
    gate = new DailyBudgetGate({ pool: app.db.pool, budgetMicroUsd: BUDGET_MICRO_USD })
    recorder = new DailySpendRecorder(app.db.pool)
  })

  afterAll(async () => {
    await app?.stop()
  })

  test("admits below the budget and denies once the day's recorded spend reaches it, per workspace", async () => {
    const [{ workspaceId: capped }, { workspaceId: other }] = [await app.createWorkspace(), await app.createWorkspace()]
    await app.db.pool.query(sql`
      INSERT INTO ai_daily_spend (workspace_id, day, spent_micro_usd)
      VALUES (${other}, (NOW() AT TIME ZONE 'UTC')::date - 1, 5000000)
    `)

    await recorder.recordUsage(usage(capped, 0.4))
    await recorder.recordUsage(usage(capped, 0.4))
    const below = await gate.admit({ workspaceId: capped, functionId: "boundary-extraction" })
    await recorder.recordUsage(usage(capped, 0.2))
    const reached = await gate.admit({ workspaceId: capped, functionId: "boundary-extraction" })
    const otherToday = await gate.admit({ workspaceId: other, functionId: "boundary-extraction" })

    expect({ below, reached, otherToday }).toEqual({
      below: { allowed: true },
      reached: { allowed: false, reason: "workspace_limit" },
      otherToday: { allowed: true },
    })
  })

  test("below the budget extraction runs; at the budget the job is deferred to the next UTC day, not failed", async () => {
    const { workspaceId, integrationKey } = await app.createWorkspace()
    await app.ingest(integrationKey, [
      author("U0SYNTHA1", "Synthetic Ada"),
      container("C0SYNTH01", "public"),
      message("C0SYNTH01", 10, "U0SYNTHA1", "Synthetic first message"),
    ])
    await app.memory.drain()
    const conversationsBelow = await app.db.pool.query(sql`
      SELECT id FROM conversations WHERE workspace_id = ${workspaceId}
    `)

    await recorder.recordUsage(usage(workspaceId, 1))
    await app.ingest(integrationKey, [message("C0SYNTH01", 20, "U0SYNTHA1", "Synthetic second message")])
    const deferred = await until(async () => {
      const result = await app.db.pool.query<{
        process_after: Date
        failed_count: number
        dlq_at: Date | null
        completed_at: Date | null
      }>(sql`
        SELECT process_after, failed_count, dlq_at, completed_at FROM queue_messages
        WHERE workspace_id = ${workspaceId} AND queue_name = ${MemoryJobQueues.BOUNDARY_EXTRACT}
          AND completed_at IS NULL AND process_after > NOW() + INTERVAL '1 minute'
      `)
      return result.rows[0] ?? null
    })
    const now = new Date()
    const nextUtcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)

    expect({
      conversationsBelow: conversationsBelow.rows.length,
      failedCount: deferred.failed_count,
      dlq: deferred.dlq_at,
      deferredToNextUtcMidnight: Math.abs(deferred.process_after.getTime() - nextUtcMidnight) < 1000,
    }).toEqual({ conversationsBelow: 1, failedCount: 0, dlq: null, deferredToNextUtcMidnight: true })
  })

  test("the provider parts deny an engine call at the budget before any provider request", async () => {
    const { workspaceId } = await app.createWorkspace()
    const parts = await createAIParts(
      {
        useStubAI: false,
        openrouterApiKey: "sk-or-synthetic-never-sent",
        modelOverrides: {},
        dailyBudgetMicroUsd: 1,
      },
      app.db.pool
    )
    await app.db.pool.query(sql`
      INSERT INTO ai_daily_spend (workspace_id, day, spent_micro_usd)
      VALUES (${workspaceId}, (NOW() AT TIME ZONE 'UTC')::date, 1)
    `)

    await expect(parts.embeddingService.embed("Synthetic text", { workspaceId })).rejects.toBeInstanceOf(
      AISpendDeniedError
    )
  })

  test("only a spend denial is deferred", () => {
    const now = new Date("2026-12-06T22:30:00.000Z")
    const denied = new AISpendDeniedError({ workspaceId: "ws_synthetic", functionId: "embed" }, "workspace_limit")
    expect({
      denied: deferSpendDeniedToNextUtcDay(denied, now),
      other: deferSpendDeniedToNextUtcDay(new Error("provider down"), now),
    }).toEqual({ denied: 90 * 60 * 1000, other: null })
  })
})
