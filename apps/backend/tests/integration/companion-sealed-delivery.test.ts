import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import type { RawChatFn, RawChatRequest } from "@threahq/enclave/src/llm"
import { addTestMember, setupIsolatedTestDatabase, withTransaction } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { userId, workspaceId } from "../../src/lib/id"
import { createModelCallTracker } from "../../evals/framework/runner"
import { createUsageAccumulator, type EvalContext } from "../../evals/framework/types"
import {
  contentContainsEvaluator,
  sessionAnswerEvaluator,
  shouldRespondEvaluator,
} from "../../evals/suites/companion/evaluators"
import {
  companionSealedSuite,
  pinAriadneToEvalModel,
  runSealedCompanionTask,
} from "../../evals/suites/companion/sealed-delivery"
import { readUrlCall, textReply, withStubbedPage } from "./sealed-turn-stubs"

const PAGE_URL = "https://93.184.216.34/cookie-guidance"
const PAGE_MARKER = "COOKIE-MARKER-9c2d"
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

  test("should replay the earlier turn's tool result when a sealed case has earlier turns", async () => {
    const caseItem = companionSealedSuite.cases.find(
      (c) => c.id === "scratchpad-companion-session-memory-page-detail-001"
    )!
    const input = {
      ...caseItem.input,
      earlierTurns: [{ message: `${PAGE_URL} read the whole thing and summarize it` }],
    }
    const expected = {
      ...caseItem.expectedOutput,
      responseCharacteristics: { shouldAnswerFromSession: PAGE_URL },
    }
    const ctx = await evalContext()
    await pinAriadneToEvalModel(ctx)
    const seen: RawChatRequest[] = []
    const rawChat: RawChatFn = async (req) => {
      seen.push(req)
      const prompt = JSON.stringify(req.messages)
      if (prompt.includes(input.message)) return textReply("It recommends the __Host-Http- prefix.")
      if (prompt.includes(PAGE_MARKER)) return textReply("The page covers spring tides.")
      return readUrlCall(PAGE_URL, "call_cookie")
    }

    const output = await withStubbedPage(PAGE_MARKER, () => runSealedCompanionTask(input, ctx, { rawChat }))

    expect(output.error).toBeUndefined()
    expect(output.earlierTurns?.[0]?.messages).toEqual([{ content: "The page covers spring tides." }])
    expect(output.messages).toEqual([{ content: "It recommends the __Host-Http- prefix." }])
    const turnTwo = JSON.stringify(seen.find((req) => JSON.stringify(req.messages).includes(input.message))?.messages)
    expect(turnTwo).toContain("call_cookie")
    expect(turnTwo).toContain(PAGE_MARKER)
    expect(sessionAnswerEvaluator.evaluate(output, expected, ctx)).toMatchObject({ passed: true })
  }, 60_000)
})
