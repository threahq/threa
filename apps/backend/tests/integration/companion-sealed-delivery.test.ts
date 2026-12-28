import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import type { RawChatFn, RawChatRequest } from "@threahq/enclave/src/llm"
import { addTestMember, setupIsolatedTestDatabase, withTransaction } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { userId, workspaceId } from "../../src/lib/id"
import { createModelCallTracker } from "../../evals/framework/runner"
import { createUsageAccumulator, type EvalContext } from "../../evals/framework/types"
import { contentContainsEvaluator, shouldRespondEvaluator } from "../../evals/suites/companion/evaluators"
import {
  companionSealedSuite,
  pinAriadneToEvalModel,
  runSealedCompanionTask,
} from "../../evals/suites/companion/sealed-delivery"

const REPLY = "Microservices fit when separate teams own separate services; otherwise start with a modular monolith."

describe("sealed companion eval delivery", () => {
  let pool: Pool
  let cleanup: () => Promise<void>

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("companion_sealed_delivery")
    pool = isolated.pool
    cleanup = isolated.cleanup
  }, 120_000)

  afterAll(async () => cleanup(), 120_000)

  async function evalContext(): Promise<EvalContext> {
    const workspace = workspaceId()
    const workosUserId = userId()
    const member = await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: workspace,
        name: "Sealed eval",
        slug: workspace,
        createdBy: workosUserId,
      })
      return addTestMember(client, workspace, workosUserId)
    })
    const usage = createUsageAccumulator()
    return {
      pool,
      workspaceId: workspace,
      userId: member.id,
      permutation: { model: "openrouter:anthropic/claude-haiku-5.5" },
      usage,
      trackModelCall: createModelCallTracker(usage),
      signal: new AbortController().signal,
      credentials: {
        webSearchEngines: [
          {
            name: "exa",
            search: async () => {
              throw new Error("the stub turn never searches")
            },
          },
        ],
      },
    } as unknown as EvalContext
  }

  test("should hand the evaluators the decrypted reply when a case runs through the enclave turn", async () => {
    const caseItem = companionSealedSuite.cases.find((c) => c.id === "scratchpad-companion-context-aware-001")!
    const ctx = await evalContext()
    await pinAriadneToEvalModel(ctx)
    const seen: RawChatRequest[] = []
    const rawChat: RawChatFn = async (req) => {
      seen.push(req)
      return { message: { content: REPLY }, model: req.model, usage: { prompt_tokens: 10, completion_tokens: 5 } }
    }

    const output = await runSealedCompanionTask(caseItem.input, ctx, { rawChat })

    expect(output.error).toBeUndefined()
    expect(output.messages).toEqual([{ content: REPLY }])
    expect(seen[0]?.model).toBe("anthropic/claude-haiku-5.5")
    const prompt = JSON.stringify(seen[0]?.messages)
    expect(prompt).toContain("I'm thinking of using a microservices architecture for the new project")
    expect(prompt).toContain("What do you think about that approach?")
    expect(shouldRespondEvaluator.evaluate(output, caseItem.expectedOutput, ctx)).toMatchObject({ passed: true })
    expect(contentContainsEvaluator.evaluate(output, caseItem.expectedOutput, ctx)).toMatchObject({ passed: true })
  }, 60_000)
})
