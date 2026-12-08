import { describe, test, expect, mock } from "bun:test"
import {
  AISpendDeniedError,
  type AI,
  type GenerateDecisionsOptions,
  type GenerateObjectOptions,
  type ScoreQuestion,
} from "@threahq/agent-runtime"
import { DecisionsRelevanceScorer, LLMRelevanceScorer } from "./relevance-scorer"
import { DECISIONS_MODEL_ID } from "../decisions-model"
import type { z } from "zod"
import { RELEVANCE_SCORE_LADDER } from "./config"

const CONTEXT = { workspaceId: "ws_1", userId: "usr_1" }

function aiScoring(rungByKey: Record<string, number>) {
  const calls: GenerateDecisionsOptions[] = []
  const generateDecisions = mock(async (options: GenerateDecisionsOptions) => {
    calls.push(options)
    const legend = Object.fromEntries(RELEVANCE_SCORE_LADDER.map((rung, index) => [String(index), rung]))
    return {
      answers: Object.fromEntries(
        Object.keys(options.questions).map((key) => [
          key,
          { type: "score" as const, score: rungByKey[key] ?? 0, legend, probabilities: {}, confidence: 0.9 },
        ])
      ),
      usage: {},
    }
  })
  return { ai: { generateDecisions } as unknown as AI, calls }
}

const candidates = [{ abstract: "first" }, { abstract: "second" }, { abstract: "third" }]

const scorer = (ai: AI) => new DecisionsRelevanceScorer({ ai, subject: "chat messages", functionId: "search-score" })

describe("DecisionsRelevanceScorer", () => {
  test("asks one ladder question per candidate against one shared state", async () => {
    const { ai, calls } = aiScoring({})
    await scorer(ai).score("deploy rollback", candidates, CONTEXT)

    const call = calls[0]!
    expect(Object.keys(call.questions)).toEqual(["c0", "c1", "c2"])
    expect(call.questions.c1 as ScoreQuestion).toEqual({
      type: "score",
      instructions: "How well does candidate [1] in the candidates list answer the search query?",
      criteria: [...RELEVANCE_SCORE_LADDER],
    })
    expect(call.model).toBe(DECISIONS_MODEL_ID)
    expect(call.state).toEqual({
      subject: "chat messages",
      query: "deploy rollback",
      candidates: [
        { index: 0, text: "first" },
        { index: 1, text: "second" },
        { index: 2, text: "third" },
      ],
    })
  })

  test("propagates a provider failure so the caller holding the breaker sees it", async () => {
    const ai = {
      generateDecisions: mock(async () => {
        throw new Error("decisions endpoint down")
      }),
    } as unknown as AI
    await expect(scorer(ai).score("q", candidates, CONTEXT)).rejects.toThrow("decisions endpoint down")
  })
})

describe("LLMRelevanceScorer", () => {
  const MODEL = "openai:gpt-6-luna"

  function aiAnswering(answer: (options: GenerateObjectOptions<z.ZodType>) => Promise<unknown>) {
    const calls: GenerateObjectOptions<z.ZodType>[] = []
    // Like the real wrapper, the reply only comes back when it satisfies the schema the caller sent.
    const generateObject = mock(async (options: GenerateObjectOptions<z.ZodType>) => {
      calls.push(options)
      return { value: options.schema.parse(await answer(options)) }
    })
    const generateDecisions = mock(async () => {
      throw new Error("the language scorer called the decision model")
    })
    return { ai: { generateObject, generateDecisions } as unknown as AI, calls }
  }

  const llmScorer = (ai: AI, timeoutMs?: number) =>
    new LLMRelevanceScorer({ ai, subject: "chat messages", functionId: "search-score", model: MODEL, timeoutMs })

  test("asks the model for one ladder rung per candidate and rescales each onto [0, 1] in input order", async () => {
    const { ai, calls } = aiAnswering(async () => ({ c0: 0, c1: 3, c2: 1 }))
    const scores = await llmScorer(ai).score("deploy rollback", candidates, CONTEXT)

    const call = calls[0]!
    const [system, user] = call.messages.map((message) => message.content as string)
    expect({
      scores,
      model: call.model,
      context: call.context,
      laddered: RELEVANCE_SCORE_LADDER.every((rung, index) => system!.includes(`${index}: ${rung}`)),
      state: user!.includes(
        JSON.stringify({
          subject: "chat messages",
          query: "deploy rollback",
          candidates: [
            { index: 0, text: "first" },
            { index: 1, text: "second" },
            { index: 2, text: "third" },
          ],
        })
      ),
      asksAboutCandidateTwo: user!.includes(
        "c2: How well does candidate [2] in the candidates list answer the search query?"
      ),
    }).toEqual({
      scores: [0, 1, 1 / 3],
      model: MODEL,
      context: { workspaceId: "ws_1", userId: "usr_1", origin: "user" },
      laddered: true,
      state: true,
      asksAboutCandidateTwo: true,
    })
  })

  test("returns null, not a partial result, when the reply misses a candidate or holds a rung off the ladder", async () => {
    const short = aiAnswering(async () => ({ c0: 3, c1: 3 }))
    const offLadder = aiAnswering(async () => ({ c0: 0, c1: 4, c2: 1 }))
    expect({
      short: await llmScorer(short.ai).score("q", candidates, CONTEXT),
      offLadder: await llmScorer(offLadder.ai).score("q", candidates, CONTEXT),
    }).toEqual({ short: null, offLadder: null })
  })

  test("rethrows a spend denial", async () => {
    const denied = new AISpendDeniedError({ workspaceId: "ws_1", functionId: "search-score" }, "workspace_limit")
    const { ai } = aiAnswering(async () => {
      throw denied
    })
    await expect(llmScorer(ai).score("q", candidates, CONTEXT)).rejects.toBe(denied)
  })
})
