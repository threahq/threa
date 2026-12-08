import { describe, it, expect, mock, spyOn } from "bun:test"
import { createAI, AISpendDeniedError, type CostRecorder } from "./ai"
import {
  DECISIONS_ENDPOINTS,
  choiceAnswer,
  isDecisionsModel,
  noulAnswer,
  requestDecisions,
  rescaleScore,
  scoreAnswer,
  type DecisionsResult,
} from "./decisions"

const TEST_COST_CONTEXT = { workspaceId: "ws_test" }

/** Captured from a real `/api/alpha/decisions` call (typesafe/jev-1.13, 2026-09-18). */
const RESPONSE_BODY = {
  model: "typesafe/jev-1.13-20260917",
  answers: {
    kind: {
      type: "choice",
      choice: "decision",
      probabilities: { decision: 1, status: 0 },
      confidence: 1,
    },
    depth: {
      type: "score",
      score: 1.83,
      legend: { "0": "nothing", "1": "a hint", "2": "the gist", "3": "fully worked out" },
      probabilities: { "0": 0, "1": 0.17, "2": 0.83, "3": 0 },
      confidence: 0.82,
    },
    actionable: { type: "noul", noul: 0.19 },
  },
  usage: { input_tokens: 409, output_tokens: 63, cost: 0.000017178 },
  id: "gen-dec-1789764626-gWuG4UShK8znNJGxGMjG",
  provider: "TypeSafe",
}

const QUESTIONS = {
  kind: {
    type: "choice" as const,
    instructions: "What is `note.text`?",
    criteria: { decision: "A choice they committed to.", status: "A passing state." },
  },
  depth: {
    type: "score" as const,
    instructions: "How complete is `note.text` as a record?",
    criteria: ["nothing", "a hint", "the gist", "fully worked out"],
  },
  actionable: { type: "noul" as const, instructions: "Does `note.text` commit someone to a task?" },
}

const STATE = { note: { text: "We decided to move the scheduler to Postgres advisory locks." } }

function stubDecisions(body: unknown = RESPONSE_BODY, status = 200) {
  return spyOn(globalThis, "fetch").mockImplementation(
    (async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof globalThis.fetch
  )
}

describe("generateDecisions", () => {
  it("sends the decisions protocol and returns every answer with usage", async () => {
    const fetchSpy = stubDecisions()
    try {
      const ai = createAI({ openrouter: { apiKey: "test-key" } })
      const result = await ai.generateDecisions({
        context: TEST_COST_CONTEXT,
        model: "openrouter:typesafe/jev-1.13",
        state: STATE,
        questions: QUESTIONS,
      })

      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
      expect(url).toBe(DECISIONS_ENDPOINTS.openrouter)
      expect({
        method: init.method,
        authorization: (init.headers as Record<string, string>).Authorization,
        body: JSON.parse(init.body as string),
      }).toEqual({
        method: "POST",
        authorization: "Bearer test-key",
        body: { model: "typesafe/jev-1.13", state: STATE, questions: QUESTIONS },
      })

      expect(result).toEqual({
        answers: RESPONSE_BODY.answers as DecisionsResult["answers"],
        usage: { promptTokens: 409, completionTokens: 63, totalTokens: 472, cost: 0.000017178 },
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("records usage against the workspace", async () => {
    const fetchSpy = stubDecisions()
    try {
      const recordUsage = mock<CostRecorder["recordUsage"]>(async () => {})
      const ai = createAI({ openrouter: { apiKey: "test-key" }, costRecorder: { recordUsage } })
      await ai.generateDecisions({
        model: "openrouter:typesafe/jev-1.13",
        state: STATE,
        questions: QUESTIONS,
        context: { workspaceId: "ws_123" },
        telemetry: { functionId: "boundary-extract", metadata: { streamId: "stream_1" } },
      })

      const [call] = recordUsage.mock.calls[0]
      expect({
        workspaceId: call.workspaceId,
        functionId: call.functionId,
        model: call.model,
        provider: call.provider,
        origin: call.origin,
        usage: call.usage,
        metadata: call.metadata,
      }).toEqual({
        workspaceId: "ws_123",
        functionId: "boundary-extract",
        model: "typesafe/jev-1.13",
        provider: "openrouter",
        origin: "system",
        usage: { promptTokens: 409, completionTokens: 63, totalTokens: 472, cost: 0.000017178 },
        metadata: { streamId: "stream_1" },
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("is denied by the spend gate before the provider is called", async () => {
    const fetchSpy = stubDecisions()
    try {
      const ai = createAI({
        openrouter: { apiKey: "test-key" },
        spendGate: { admit: async () => ({ allowed: false as const, reason: "workspace_limit" as const }) },
      })
      const call = ai.generateDecisions({
        model: "openrouter:typesafe/jev-1.13",
        state: STATE,
        questions: QUESTIONS,
        context: { workspaceId: "ws_123" },
        telemetry: { functionId: "boundary-extract" },
      })

      await expect(call).rejects.toBeInstanceOf(AISpendDeniedError)
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("throws with the provider's message on a non-2xx", async () => {
    const fetchSpy = stubDecisions({ error: { message: "model not found" } }, 404)
    try {
      const ai = createAI({ openrouter: { apiKey: "test-key" } })
      const call = ai.generateDecisions({
        context: TEST_COST_CONTEXT,
        model: "openrouter:typesafe/jev-1.13",
        state: STATE,
        questions: QUESTIONS,
      })
      await expect(call).rejects.toThrow(/404.*model not found/)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("gives up on a provider that stops answering", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async (_url: string, init: RequestInit) =>
        await new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason))
        })) as unknown as typeof globalThis.fetch
    )
    try {
      const call = requestDecisions({
        endpoint: DECISIONS_ENDPOINTS.openrouter,
        apiKey: "test-key",
        modelId: "typesafe/jev-1.13",
        state: STATE,
        questions: QUESTIONS,
        timeoutMs: 10,
      })
      await expect(call).rejects.toMatchObject({ name: "TimeoutError" })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("throws rather than return a half-parsed answer when the shape changes", async () => {
    const fetchSpy = stubDecisions({ answers: { kind: { type: "choice", choice: "decision" } }, usage: {} })
    try {
      const ai = createAI({ openrouter: { apiKey: "test-key" } })
      const call = ai.generateDecisions({
        context: TEST_COST_CONTEXT,
        model: "openrouter:typesafe/jev-1.13",
        state: STATE,
        questions: QUESTIONS,
      })
      await expect(call).rejects.toThrow(/did not match the expected shape/)
    } finally {
      fetchSpy.mockRestore()
    }
  })
  it("records an access-log disclose row for the egress", async () => {
    const fetchSpy = stubDecisions()
    const recorded: unknown[] = []
    try {
      const ai = createAI({
        openrouter: { apiKey: "test-key" },
        accessLogSink: { record: (event) => void recorded.push(event) },
      })
      await ai.generateDecisions({
        model: "openrouter:typesafe/jev-1.13",
        state: STATE,
        questions: QUESTIONS,
        context: { workspaceId: "ws_1" },
        telemetry: { functionId: "test-decision" },
      })

      expect(recorded).toEqual([
        {
          functionId: "test-decision",
          provider: "openrouter",
          modelId: "typesafe/jev-1.13",
          context: { workspaceId: "ws_1" },
          metadata: undefined,
        },
      ])
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("keeps the answers when the endpoint omits usage", async () => {
    const { usage: _usage, ...withoutUsage } = RESPONSE_BODY
    const fetchSpy = stubDecisions(withoutUsage)
    try {
      const ai = createAI({ openrouter: { apiKey: "test-key" } })
      const result = await ai.generateDecisions({
        context: TEST_COST_CONTEXT,
        model: "openrouter:typesafe/jev-1.13",
        state: STATE,
        questions: QUESTIONS,
      })

      expect(result).toEqual({
        answers: RESPONSE_BODY.answers as DecisionsResult["answers"],
        usage: { promptTokens: undefined, completionTokens: undefined, totalTokens: undefined, cost: undefined },
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("reports the status when the error body is not JSON", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () => new Response("<html>502 Bad Gateway</html>", { status: 502 })) as unknown as typeof globalThis.fetch
    )
    try {
      const call = requestDecisions({
        endpoint: DECISIONS_ENDPOINTS.openrouter,
        apiKey: "test-key",
        modelId: "typesafe/jev-1.13",
        state: STATE,
        questions: QUESTIONS,
      })
      await expect(call).rejects.toThrow(/failed \(502\): <html>502 Bad Gateway<\/html>/)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("generateDecisions direct from TypeSafe", () => {
  const JEV = "typesafe:jev-1.13.0"
  const TYPESAFE_BODY = {
    model: "jev-1.13.0",
    answers: RESPONSE_BODY.answers,
    usage: { input_tokens: 10_000, output_tokens: 500 },
  }

  it("calls TypeSafe with the TypeSafe key and records the cost from its own price, output free", async () => {
    const fetchSpy = stubDecisions(TYPESAFE_BODY)
    try {
      const recordUsage = mock<CostRecorder["recordUsage"]>(async () => {})
      const ai = createAI({
        openrouter: { apiKey: "openrouter-key" },
        typesafe: { apiKey: "typesafe-key" },
        costRecorder: { recordUsage },
      })
      const result = await ai.generateDecisions({
        context: TEST_COST_CONTEXT,
        model: JEV,
        state: STATE,
        questions: QUESTIONS,
      })

      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
      // 10,000 input tokens × $0.042 per 1M; TypeSafe bills no output
      const usage = {
        promptTokens: 10_000,
        completionTokens: 500,
        totalTokens: 10_500,
        cachedPromptTokens: 0,
        reasoningTokens: undefined,
        cost: 0.00042,
      }
      const [call] = recordUsage.mock.calls[0]
      expect({
        url,
        authorization: (init.headers as Record<string, string>).Authorization,
        body: JSON.parse(init.body as string),
        answers: result.answers,
        usage: { ...result.usage, cost: Number(result.usage.cost?.toFixed(9)) },
        recorded: { provider: call.provider, model: call.model, cost: Number(call.usage.cost?.toFixed(9)) },
      }).toEqual({
        url: "https://api.typesafe.ai/v1/systemone",
        authorization: "Bearer typesafe-key",
        body: { model: "jev-1.13.0", state: STATE, questions: QUESTIONS },
        answers: RESPONSE_BODY.answers as DecisionsResult["answers"],
        usage,
        recorded: { provider: "typesafe", model: "jev-1.13.0", cost: 0.00042 },
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("refuses an unpriced TypeSafe model, or one with no key, before the provider is called", async () => {
    const fetchSpy = stubDecisions(TYPESAFE_BODY)
    try {
      const call = (ai: ReturnType<typeof createAI>, model: string) =>
        ai.generateDecisions({ context: TEST_COST_CONTEXT, model, state: STATE, questions: QUESTIONS })
      await expect(call(createAI({ typesafe: { apiKey: "typesafe-key" } }), "typesafe:jev-1.13")).rejects.toThrow(
        /No price for typesafe model "jev-1.13"/
      )
      await expect(call(createAI({ openrouter: { apiKey: "openrouter-key" } }), JEV)).rejects.toThrow(
        /TYPESAFE_API_KEY.*typesafe\.apiKey/
      )
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("throws rather than record a free call when TypeSafe omits usage", async () => {
    const { usage: _usage, ...withoutUsage } = TYPESAFE_BODY
    const fetchSpy = stubDecisions(withoutUsage)
    try {
      const ai = createAI({ typesafe: { apiKey: "typesafe-key" } })
      await expect(
        ai.generateDecisions({ context: TEST_COST_CONTEXT, model: JEV, state: STATE, questions: QUESTIONS })
      ).rejects.toThrow(/did not return token usage for typesafe:jev-1.13.0/)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("is a decisions model in both forms, so neither goes down chat completions", () => {
    expect([JEV, "openrouter:typesafe/jev-1.13", "anthropic:claude-haiku-5-5"].map(isDecisionsModel)).toEqual([
      true,
      true,
      false,
    ])
  })
})

describe("decision answer accessors", () => {
  const result: DecisionsResult = {
    answers: RESPONSE_BODY.answers as DecisionsResult["answers"],
    usage: {},
  }

  it("reads each answer type", () => {
    expect({
      choice: choiceAnswer(result, "kind").choice,
      score: rescaleScore(scoreAnswer(result, "depth"), 7),
      noul: noulAnswer(result, "actionable"),
    }).toEqual({ choice: "decision", score: 4.27, noul: 0.19 })
  })

  it("throws when a question went unanswered", () => {
    expect(() => choiceAnswer(result, "missing")).toThrow(/"missing" is missing/)
  })

  it("throws when the answer is a different question type", () => {
    expect(() => noulAnswer(result, "kind")).toThrow(/is a choice question, expected noul/)
  })
})
