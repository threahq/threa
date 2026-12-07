import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import { sql } from "@threahq/backend-common"
import { MemoryJobQueues, StubBoundaryExtractor } from "@threahq/memory"
import { DailyBudgetGate, DailySpendRecorder, deferSpendDeniedToNextUtcDay } from "../../src/ai-spend"
import { createAIParts, createStubAIParts } from "../../src/main-deps"
import { startMemoryTestApp, until, type MemoryTestApp } from "../app"
import { author, container, message } from "../ingest-ops"

const BUDGET_MICRO_USD = 1_000_000

const usage = (workspaceId: string, cost: number) => ({
  workspaceId,
  functionId: "boundary-extraction",
  model: "openai/gpt-6-luna",
  provider: "openrouter",
  origin: "system" as const,
  usage: { cost },
})

describe("AI daily spend cap", () => {
  let app: MemoryTestApp
  let gate: DailyBudgetGate
  let recorder: DailySpendRecorder

  beforeAll(async () => {
    const stubExtractor = new StubBoundaryExtractor()
    app = await startMemoryTestApp("ai_spend", {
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

  test("calls on direct providers charge the workspace's day at their locally computed price", async () => {
    const { workspaceId } = await app.createWorkspace()
    const haiku = { modelId: "anthropic:claude-haiku-5-5" }
    const parts = await createAIParts(
      {
        useStubAI: false,
        anthropicApiKey: "synthetic-anthropic-key-never-sent",
        openaiApiKey: "synthetic-openai-key-never-sent",
        typesafeApiKey: "synthetic-typesafe-key-never-sent",
        modelOverrides: {
          "boundary-extraction": haiku,
          "memo:classifier": haiku,
          "memo:memorizer": haiku,
          "memo:reranker": haiku,
          "search:expansion": haiku,
          "search:refine": haiku,
          decisions: { modelId: "typesafe:jev-1.13.0" },
          embedding: { modelId: "openai:text-embedding-3-small" },
        },
        dailyBudgetMicroUsd: null,
      },
      app.db.pool
    )
    const respond = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
    const urls: string[] = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: Parameters<typeof fetch>[0],
      init: Parameters<typeof fetch>[1]
    ) => {
      const url = String(input instanceof Request ? input.url : input)
      urls.push(url)
      if (url === "https://api.openai.com/v1/embeddings") {
        return respond({
          object: "list",
          data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
          model: "text-embedding-3-small",
          usage: { prompt_tokens: 1_000_000, total_tokens: 1_000_000 },
        })
      }
      const { questions } = JSON.parse(String(init?.body)) as { questions: Record<string, { criteria: string[] }> }
      return respond({
        model: "jev-1.13.0",
        answers: Object.fromEntries(
          Object.entries(questions).map(([key, question]) => [
            key,
            {
              type: "score",
              score: 0,
              legend: Object.fromEntries(question.criteria.map((level, index) => [String(index), level])),
              probabilities: {},
              confidence: 1,
            },
          ])
        ),
        usage: { input_tokens: 1_000_000, output_tokens: 1_000 },
      })
    }) as unknown as typeof globalThis.fetch)
    try {
      await parts.embeddingService.embed("Synthetic text", { workspaceId })
      await parts.messageScorer.score("Synthetic query", [{ abstract: "Synthetic candidate" }], { workspaceId })
    } finally {
      fetchSpy.mockRestore()
    }
    const spent = await app.db.pool.query<{ spent_micro_usd: string }>(sql`
      SELECT spent_micro_usd FROM ai_daily_spend WHERE workspace_id = ${workspaceId}
    `)

    // 1M embedding tokens at $0.02, plus 1M TypeSafe input tokens at $0.042 with output free
    expect({ urls, spentMicroUsd: Number(spent.rows[0]?.spent_micro_usd) }).toEqual({
      urls: ["https://api.openai.com/v1/embeddings", "https://api.typesafe.ai/v1/systemone"],
      spentMicroUsd: 62_000,
    })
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
