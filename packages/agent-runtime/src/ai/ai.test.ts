import { describe, it, expect, mock, spyOn } from "bun:test"
import { z } from "zod"
import { tool } from "ai"
import {
  parseModelId,
  createAI,
  applyCacheBreakpoints,
  modelKind,
  type CostRecorder,
  type SpendAdmissionRequest,
} from "./ai"
import { AISpendDeniedError } from "./errors"
import { createModelRegistry } from "./model-registry"

const TEST_COST_CONTEXT = { workspaceId: "ws_test" }

describe("parseModelId", () => {
  it("should parse openrouter model with nested path", () => {
    const result = parseModelId("openrouter:anthropic/claude-haiku-4.5")

    expect(result).toEqual({
      provider: "openrouter",
      modelId: "anthropic/claude-haiku-4.5",
      modelProvider: "anthropic",
      modelName: "claude-haiku-4.5",
    })
  })
})

describe("createAI", () => {
  describe("configuration", () => {
    it("should throw when provider not configured", () => {
      const ai = createAI({})

      expect(() => ai.getLanguageModel("openrouter:anthropic/claude-haiku-4.5")).toThrow("OpenRouter not configured")
    })
  })
})

describe("spend admission", () => {
  function spyOnProvider() {
    return spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(
          JSON.stringify({
            id: "gen_test",
            model: "openai/gpt-5.6-luna",
            choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )) as unknown as typeof globalThis.fetch
    )
  }

  function callEveryMethod(ai: ReturnType<typeof createAI>) {
    const context = { workspaceId: "ws_123", userId: "usr_1" }
    const messages = [{ role: "user" as const, content: "test" }]

    return [
      ai.generateText({ model: "openrouter:openai/gpt-5.6-luna", messages, context, telemetry: { functionId: "a" } }),
      ai.generateObject({
        model: "openrouter:openai/gpt-5.6-luna",
        schema: z.object({ answer: z.string() }),
        messages,
        context,
        telemetry: { functionId: "b" },
      }),
      ai.generateTextWithTools({
        model: ai.getLanguageModel("openrouter:openai/gpt-5.6-luna"),
        modelString: "openrouter:openai/gpt-5.6-luna",
        messages,
        tools: {},
        context,
        telemetry: { functionId: "c" },
      }),
      ai.embed({
        model: "openrouter:openai/text-embedding-3-small",
        value: "x",
        context,
        telemetry: { functionId: "d" },
      }),
      ai.embedMany({
        model: "openrouter:openai/text-embedding-3-small",
        values: ["x"],
        context,
        telemetry: { functionId: "e" },
      }),
      ai.generateDecisions({
        model: "openrouter:typesafe/jev-1.13",
        state: {},
        questions: { q: { type: "noul", instructions: "?" } },
        context,
        telemetry: { functionId: "f" },
      }),
    ]
  }

  it("should deny every method before the provider is called when the gate denies", async () => {
    const fetchSpy = spyOnProvider()
    try {
      const admit = mock(async (_request: SpendAdmissionRequest) => ({
        allowed: false as const,
        reason: "workspace_limit" as const,
      }))
      const ai = createAI({ openrouter: { apiKey: "test-key" }, spendGate: { admit } })
      const calls = callEveryMethod(ai)
      const results = await Promise.allSettled(calls)

      expect(results.map((r) => (r.status === "rejected" ? r.reason : r))).toEqual(
        ["a", "b", "c", "d", "e", "f"].map(() => expect.any(AISpendDeniedError))
      )
      expect(admit.mock.calls.map(([request]) => request)).toEqual(
        ["a", "b", "c", "d", "e", "f"].map((functionId) => ({ workspaceId: "ws_123", userId: "usr_1", functionId }))
      )
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("should refuse every method before the gate and the provider when beforeCall throws", async () => {
    const fetchSpy = spyOnProvider()
    try {
      const admit = mock(async (_request: SpendAdmissionRequest) => ({ allowed: true as const }))
      const refusal = new Error("held connection")
      const beforeCall = mock((_functionId: string) => {
        throw refusal
      })
      const ai = createAI({ openrouter: { apiKey: "test-key" }, spendGate: { admit }, beforeCall })

      const results = await Promise.allSettled(callEveryMethod(ai))

      expect(results.map((r) => (r.status === "rejected" ? r.reason : r))).toEqual(
        ["a", "b", "c", "d", "e", "f"].map(() => refusal)
      )
      expect(beforeCall.mock.calls.map(([functionId]) => functionId)).toEqual(["a", "b", "c", "d", "e", "f"])
      expect(admit).not.toHaveBeenCalled()
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("should call the provider when the gate admits", async () => {
    const fetchSpy = spyOnProvider()
    try {
      const ai = createAI({
        openrouter: { apiKey: "test-key" },
        spendGate: { admit: async () => ({ allowed: true }) },
      })
      const result = await ai.generateText({
        telemetry: { functionId: "test" },
        model: "openrouter:openai/gpt-5.6-luna",
        messages: [{ role: "user", content: "test" }],
        context: { workspaceId: "ws_123" },
      })
      expect(result.value).toBe("ok")
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("generation reasoning and usage", () => {
  function openRouterResponse(content: string, usage: Record<string, unknown> = {}) {
    return new Response(
      JSON.stringify({
        id: "gen_test",
        model: "openai/gpt-5.6-luna",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16, ...usage },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    )
  }

  it("extracts standard reasoning tokens and forwards them to the cost recorder", async () => {
    const recorded: Array<{ usage: { reasoningTokens?: number } }> = []
    const recordUsage = mock(async (params: { usage: { reasoningTokens?: number } }) => {
      recorded.push(params)
    })
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () =>
      openRouterResponse("ok", {
        completion_tokens_details: { reasoning_tokens: 4 },
      })) as unknown as typeof globalThis.fetch)
    try {
      const ai = createAI({ openrouter: { apiKey: "test-key" }, costRecorder: { recordUsage } })
      const result = await ai.generateText({
        telemetry: { functionId: "test" },
        model: "openrouter:openai/gpt-5.6-luna",
        messages: [{ role: "user", content: "test" }],
        context: { workspaceId: "ws_1" },
      })
      expect(result.usage.reasoningTokens).toBe(4)
      expect(recorded[0]?.usage.reasoningTokens).toBe(4)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("GPT-6 Luna Responses", () => {
  const modelString = "openrouter:openai/gpt-6-luna"
  const usage = {
    input_tokens: 21,
    output_tokens: 9,
    total_tokens: 30,
    input_tokens_details: { cached_tokens: 4 },
    output_tokens_details: { reasoning_tokens: 3 },
    cost: 0.000042,
  }
  function reply(output: unknown[], reportedUsage: Record<string, unknown> = usage) {
    return new Response(
      JSON.stringify({
        id: "resp_test",
        created_at: 1730000000,
        model: "openai/gpt-6-luna",
        status: "completed",
        output,
        usage: reportedUsage,
      }),
      { headers: { "content-type": "application/json" } }
    )
  }
  const text = (value: string) => ({
    type: "message",
    id: "msg_test",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: value, annotations: [] }],
  })

  it("should use Chat Completions for tool-free calls and preserve usage after admission and disclosure", async () => {
    const requests: Array<{ path: string; body: any }> = []
    const events: string[] = []
    const recordUsage = mock(async (params: any) => {
      events.push("record")
      expect(params.usage).toEqual({
        promptTokens: 21,
        completionTokens: 9,
        totalTokens: 30,
        cachedPromptTokens: 4,
        reasoningTokens: 3,
        cost: 0.000042,
      })
    })
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: any, init: any) => {
      requests.push({ path: String(input), body: JSON.parse(init.body) })
      events.push("fetch")
      return new Response(
        JSON.stringify({
          id: "gen_test",
          choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 21,
            completion_tokens: 9,
            total_tokens: 30,
            cost: 0.000042,
            prompt_tokens_details: { cached_tokens: 4 },
            completion_tokens_details: { reasoning_tokens: 3 },
          },
        }),
        { headers: { "content-type": "application/json" } }
      )
    }) as typeof fetch)
    try {
      const ai = createAI({
        openrouter: { apiKey: "test-key" },
        costRecorder: { recordUsage },
        spendGate: {
          admit: async () => {
            events.push("admit")
            return { allowed: true }
          },
        },
        accessLogSink: {
          record: () => {
            events.push("disclose")
          },
        },
      })
      const result = await ai.generateText({
        telemetry: { functionId: "test" },
        model: modelString,
        messages: [{ role: "user", content: "hi" }],
        context: { workspaceId: "ws_1" },
      })
      await ai.generateText({
        telemetry: { functionId: "test" },
        context: TEST_COST_CONTEXT,
        model: "openrouter:openai/gpt-5-mini",
        messages: [{ role: "user", content: "hi" }],
      })
      expect({ value: result.value, usage: result.usage, events, paths: requests.map((r) => r.path) }).toEqual({
        value: "hello",
        usage: {
          promptTokens: 21,
          completionTokens: 9,
          totalTokens: 30,
          cachedPromptTokens: 4,
          reasoningTokens: 3,
          cost: 0.000042,
        },
        events: ["admit", "disclose", "fetch", "record", "admit", "disclose", "fetch", "record"],
        paths: ["https://openrouter.ai/api/v1/chat/completions", "https://openrouter.ai/api/v1/chat/completions"],
      })
      expect(requests.map((r) => ({ model: r.body.model, store: r.body.store, reasoning: r.body.reasoning }))).toEqual([
        { model: "openai/gpt-6-luna", store: undefined, reasoning: undefined },
        { model: "openai/gpt-5-mini", store: undefined, reasoning: undefined },
      ])
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("should use Responses for structured output and keep exact cost accounting", async () => {
    let path = ""
    let body: Record<string, unknown> | undefined
    const recordUsage = mock(async () => {})
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: any, init: any) => {
      path = String(input)
      body = JSON.parse(init.body)
      return reply([text('{"answer":"ok"}')])
    }) as typeof fetch)
    try {
      const ai = createAI({ openrouter: { apiKey: "test-key" }, costRecorder: { recordUsage } })
      const result = await ai.generateObject({
        telemetry: { functionId: "test" },
        model: modelString,
        messages: [{ role: "user", content: "answer" }],
        schema: z.object({ answer: z.string() }),
        context: { workspaceId: "ws_1" },
      })
      expect({ path, model: body?.model, store: body?.store, value: result.value }).toEqual({
        path: "https://openrouter.ai/api/v1/responses",
        model: "openai/gpt-6-luna",
        store: false,
        value: { answer: "ok" },
      })
      expect(recordUsage).toHaveBeenCalledTimes(1)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("should send full two-step tool history without a server response pointer", async () => {
    const bodies: any[] = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (_input: any, init: any) => {
      bodies.push(JSON.parse(init.body))
      return bodies.length === 1
        ? reply([
            {
              type: "function_call",
              id: "fc_1",
              call_id: "call_1",
              name: "lookup",
              arguments: '{"query":"x"}',
              status: "completed",
            },
          ])
        : reply([text("found")])
    }) as typeof fetch)
    try {
      const ai = createAI({ openrouter: { apiKey: "test-key" } })
      const model = ai.getLanguageModel(modelString)
      await expect(
        ai.generateTextWithTools({
          telemetry: { functionId: "test" },
          context: TEST_COST_CONTEXT,
          model,
          modelString: "openrouter:openai/gpt-5.6-luna",
          messages: [{ role: "user", content: "find x" }],
        })
      ).rejects.toThrow("require the matching modelString")
      const tools = { lookup: tool({ inputSchema: z.object({ query: z.string() }), execute: async () => "result x" }) }
      const first = await ai.generateTextWithTools({
        telemetry: { functionId: "test" },
        context: TEST_COST_CONTEXT,
        model,
        modelString,
        messages: [{ role: "user", content: "find x" }],
        tools,
      })
      const second = await ai.generateTextWithTools({
        telemetry: { functionId: "test" },
        context: TEST_COST_CONTEXT,
        model,
        modelString,
        messages: [{ role: "user", content: "find x" }, ...first.response.messages],
        tools,
      })
      expect({ calls: first.toolCalls, answer: second.text, bodies }).toEqual({
        calls: [{ toolCallId: "call_1", toolName: "lookup", input: { query: "x" } }],
        answer: "found",
        bodies: [
          expect.objectContaining({ store: false, tools: [expect.objectContaining({ name: "lookup" })] }),
          expect.objectContaining({
            store: false,
            input: expect.arrayContaining([
              expect.objectContaining({ type: "function_call", call_id: "call_1" }),
              expect.objectContaining({ type: "function_call_output", call_id: "call_1" }),
            ]),
          }),
        ],
      })
      expect({ first: first.usage, second: second.usage }).toEqual({
        first: {
          promptTokens: 21,
          completionTokens: 9,
          totalTokens: 30,
          cachedPromptTokens: 4,
          reasoningTokens: 3,
          cost: 0.000042,
        },
        second: {
          promptTokens: 21,
          completionTokens: 9,
          totalTokens: 30,
          cachedPromptTokens: 4,
          reasoningTokens: 3,
          cost: 0.000042,
        },
      })
      expect(bodies[1]).not.toHaveProperty("previous_response_id")
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("should fail a Responses tool call rather than record missing cost", async () => {
    const recordUsage = mock(async () => {})
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (_input: any, _init: any) =>
      reply([text("ok")], { ...usage, cost: undefined })) as typeof fetch)
    try {
      const ai = createAI({ openrouter: { apiKey: "test-key" }, costRecorder: { recordUsage } })
      await expect(
        ai.generateTextWithTools({
          telemetry: { functionId: "test" },
          model: ai.getLanguageModel(modelString),
          modelString,
          messages: [{ role: "user", content: "hi" }],
          context: { workspaceId: "ws_1" },
        })
      ).rejects.toThrow("exact usage.cost")
      expect(recordUsage).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("direct Anthropic provider", () => {
  const HAIKU = "anthropic:claude-haiku-5-5"

  function anthropicResponse(text: string) {
    return new Response(
      JSON.stringify({
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "claude-haiku-5-5",
        content: [{ type: "text", text }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: {
          input_tokens: 1000,
          output_tokens: 500,
          cache_read_input_tokens: 2000,
          cache_creation_input_tokens: 3000,
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    )
  }

  it("refuses an anthropic model with no price, so its usage can never read as free", () => {
    const ai = createAI({ anthropic: { apiKey: "test-key" } })
    expect(() => ai.getLanguageModel("anthropic:claude-fable-5-1")).toThrow(/No price for anthropic model/)
  })

  it("rejects reasoningEffort instead of silently dropping it", async () => {
    const ai = createAI({ anthropic: { apiKey: "test-key" } })
    await expect(
      ai.generateText({
        telemetry: { functionId: "test" },
        model: HAIKU,
        messages: [{ role: "user", content: "hi" }],
        context: TEST_COST_CONTEXT,
        reasoningEffort: "medium",
      })
    ).rejects.toThrow(/reasoningEffort is only supported for OpenRouter models/)
  })

  it("calls api.anthropic.com and prices the usage from the per-model table", async () => {
    const urls: string[] = []
    const recorded: Array<{ provider: string; model: string; usage: { promptTokens?: number } }> = []
    const recordUsage = mock(async (params: { provider: string; model: string; usage: { promptTokens?: number } }) => {
      recorded.push(params)
    })
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: Parameters<typeof fetch>[0]) => {
      urls.push(String(input instanceof Request ? input.url : input))
      return anthropicResponse("ok")
    }) as unknown as typeof globalThis.fetch)
    try {
      const ai = createAI({ anthropic: { apiKey: "test-key" }, costRecorder: { recordUsage } })
      const result = await ai.generateText({
        telemetry: { functionId: "test" },
        model: HAIKU,
        messages: [{ role: "user", content: "hi" }],
        context: TEST_COST_CONTEXT,
      })

      expect(result.value).toBe("ok")
      expect(urls).toEqual(["https://api.anthropic.com/v1/messages"])
      const usage = {
        promptTokens: 6000,
        completionTokens: 500,
        totalTokens: 6500,
        cachedPromptTokens: 2000,
        reasoningTokens: undefined,
        cost: 0.000745,
      }
      expect(result.usage.cost).toBeCloseTo(usage.cost, 9)
      expect({ ...result.usage, cost: usage.cost }).toEqual(usage)
      expect(recorded[0]).toMatchObject({
        provider: "anthropic",
        model: "anthropic/claude-haiku-5.5",
        usage: { promptTokens: 6000 },
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("places cache breakpoints under the anthropic key so they reach the wire", async () => {
    const bodies: Array<Record<string, unknown>> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      _input: Parameters<typeof fetch>[0],
      init: Parameters<typeof fetch>[1]
    ) => {
      bodies.push(JSON.parse(String(init?.body)))
      return anthropicResponse("ok")
    }) as unknown as typeof globalThis.fetch)
    try {
      const ai = createAI({ anthropic: { apiKey: "test-key" } })
      await ai.generateTextWithTools({
        telemetry: { functionId: "test" },
        model: ai.getLanguageModel(HAIKU),
        modelString: HAIKU,
        system: "You are Ariadne.",
        volatileSystem: "## Current Time\n\n10:00",
        messages: [{ role: "user", content: "hi" }],
        tools: {},
        cachePrefix: true,
        context: TEST_COST_CONTEXT,
      })

      expect(bodies[0]).toMatchObject({
        system: [
          { type: "text", text: "You are Ariadne.", cache_control: { type: "ephemeral" } },
          { type: "text", text: "## Current Time\n\n10:00" },
        ],
        messages: [{ role: "user", content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }] }],
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("SubQ provider", () => {
  const SAVANT = "subq:subq-savant-1.4"

  function subqResponse(text: string) {
    return new Response(
      JSON.stringify({
        id: "chatcmpl_test",
        object: "chat.completion",
        created: 0,
        model: "subq-savant-1.4",
        choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 2000 } },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    )
  }

  it("calls api.subq.ai without a temperature and prices the usage from the per-model table", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: Parameters<typeof fetch>[0],
      init: Parameters<typeof fetch>[1]
    ) => {
      calls.push({ url: String(input instanceof Request ? input.url : input), body: JSON.parse(String(init?.body)) })
      return subqResponse("ok")
    }) as unknown as typeof globalThis.fetch)
    try {
      const ai = createAI({ subq: { apiKey: "test-key" } })
      const result = await ai.generateText({
        telemetry: { functionId: "test" },
        model: SAVANT,
        messages: [{ role: "user", content: "hi" }],
        context: TEST_COST_CONTEXT,
        temperature: 0.2,
      })

      expect(result.value).toBe("ok")
      expect(calls.map((call) => call.url)).toEqual(["https://api.subq.ai/v1/chat/completions"])
      expect(calls[0]!.body.temperature).toBeUndefined()
      expect(result.usage.cost).toBeCloseTo(0.00037, 9)
      expect(result.usage).toMatchObject({ promptTokens: 3000, completionTokens: 500, cachedPromptTokens: 2000 })
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("direct OpenAI embeddings", () => {
  const SMALL = "openai:text-embedding-3-small"

  function stubEmbeddings(urls: string[]) {
    return spyOn(globalThis, "fetch").mockImplementation((async (
      input: Parameters<typeof fetch>[0],
      init: Parameters<typeof fetch>[1]
    ) => {
      urls.push(String(input instanceof Request ? input.url : input))
      const values = (JSON.parse(String(init?.body)) as { input: string[] }).input
      return new Response(
        JSON.stringify({
          object: "list",
          data: values.map((_, index) => ({ object: "embedding", index, embedding: [0.1, 0.2] })),
          model: "text-embedding-3-small",
          usage: { prompt_tokens: 25_000, total_tokens: 25_000 },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }) as unknown as typeof globalThis.fetch)
  }

  it("calls api.openai.com and records the cost of embed and embedMany from the per-model table", async () => {
    const urls: string[] = []
    const recordUsage = mock<CostRecorder["recordUsage"]>(async () => {})
    const fetchSpy = stubEmbeddings(urls)
    try {
      const ai = createAI({ openai: { apiKey: "test-key" }, costRecorder: { recordUsage } })
      await ai.embed({ telemetry: { functionId: "test" }, model: SMALL, value: "one", context: TEST_COST_CONTEXT })
      await ai.embedMany({
        telemetry: { functionId: "test" },
        model: SMALL,
        values: ["one", "two"],
        context: TEST_COST_CONTEXT,
      })

      expect({
        urls,
        recorded: recordUsage.mock.calls.map(([call]) => ({
          provider: call.provider,
          model: call.model,
          totalTokens: call.usage.totalTokens,
          cost: Number(call.usage.cost?.toFixed(9)),
        })),
      }).toEqual({
        urls: ["https://api.openai.com/v1/embeddings", "https://api.openai.com/v1/embeddings"],
        recorded: [0, 1].map(() => ({
          provider: "openai",
          model: "openai/text-embedding-3-small",
          totalTokens: 25_000,
          cost: 0.0005,
        })),
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("direct OpenAI language models", () => {
  const LUNA_DIRECT = "openai:gpt-6-luna"

  it("generates structured output on Chat Completions without a temperature and prices it, cached input included", async () => {
    const calls: Array<{ url: string; body: Record<string, any> }> = []
    const recordUsage = mock<CostRecorder["recordUsage"]>(async () => {})
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: Parameters<typeof fetch>[0],
      init: Parameters<typeof fetch>[1]
    ) => {
      calls.push({ url: String(input instanceof Request ? input.url : input), body: JSON.parse(String(init?.body)) })
      return new Response(
        JSON.stringify({
          id: "chatcmpl_test",
          object: "chat.completion",
          created: 0,
          model: "gpt-6-luna",
          choices: [{ index: 0, message: { role: "assistant", content: '{"answer":"ok"}' }, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 3000,
            completion_tokens: 500,
            total_tokens: 3500,
            prompt_tokens_details: { cached_tokens: 2000 },
            completion_tokens_details: { reasoning_tokens: 200 },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }) as unknown as typeof globalThis.fetch)
    try {
      const ai = createAI({ openai: { apiKey: "test-key" }, costRecorder: { recordUsage } })
      const result = await ai.generateObject({
        telemetry: { functionId: "test" },
        model: LUNA_DIRECT,
        schema: z.object({ answer: z.string() }),
        messages: [{ role: "user", content: "answer" }],
        temperature: 0.1,
        context: TEST_COST_CONTEXT,
      })

      const [call] = calls
      expect({
        value: result.value,
        url: call?.url,
        model: call?.body.model,
        temperature: call?.body.temperature,
        responseFormat: call?.body.response_format?.type,
        usage: { ...result.usage, cost: Number(result.usage.cost?.toFixed(9)) },
        recorded: recordUsage.mock.calls.map(([params]) => ({ provider: params.provider, model: params.model })),
      }).toEqual({
        value: { answer: "ok" },
        url: "https://api.openai.com/v1/chat/completions",
        model: "gpt-6-luna",
        temperature: undefined,
        responseFormat: "json_schema",
        usage: {
          promptTokens: 3000,
          completionTokens: 500,
          totalTokens: 3500,
          cachedPromptTokens: 2000,
          reasoningTokens: 200,
          cost: 0.000395,
        },
        recorded: [{ provider: "openai", model: "openai/gpt-6-luna" }],
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("modelKind", () => {
  const registry = createModelRegistry()

  it("answers direct providers from their price tables and OpenRouter from the registry", () => {
    const models = [
      "anthropic:claude-haiku-5-5",
      "subq:subq-savant-1.4",
      "openai:text-embedding-3-small",
      "openai:gpt-6-luna",
      "typesafe:jev-1.13.0",
      "openrouter:openai/gpt-6-luna",
      "openrouter:openai/text-embedding-3-small",
      "openrouter:typesafe/jev-1.13",
      "anthropic:claude-fable-5-1",
      "openai:gpt-6-sol",
      "typesafe:jev-1.13",
      "openrouter:synthetic/not-a-model",
      "deepgram:nova-3",
    ]
    expect(Object.fromEntries(models.map((model) => [model, modelKind(model, registry)]))).toEqual({
      "anthropic:claude-haiku-5-5": "language",
      "subq:subq-savant-1.4": "language",
      "openai:text-embedding-3-small": "embedding",
      "openai:gpt-6-luna": "language",
      "typesafe:jev-1.13.0": "decisions",
      "openrouter:openai/gpt-6-luna": "language",
      "openrouter:openai/text-embedding-3-small": "embedding",
      "openrouter:typesafe/jev-1.13": "decisions",
      "anthropic:claude-fable-5-1": undefined,
      "openai:gpt-6-sol": undefined,
      "typesafe:jev-1.13": undefined,
      "openrouter:synthetic/not-a-model": undefined,
      "deepgram:nova-3": undefined,
    })
  })
})

describe("model routes", () => {
  const HAIKU = "anthropic/claude-haiku-5.5"

  function capture(requests: Array<{ url: string; body: any }>) {
    return spyOn(globalThis, "fetch").mockImplementation((async (input: any, init: any) => {
      const url = String(input instanceof Request ? input.url : input)
      requests.push({ url, body: JSON.parse(init.body) })
      const body = url.startsWith("https://api.anthropic.com")
        ? {
            id: "msg_test",
            type: "message",
            role: "assistant",
            model: "claude-haiku-5-5",
            content: [{ type: "text", text: "ok" }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 5 },
          }
        : {
            id: "gen_test",
            choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.00001 },
          }
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
    }) as typeof fetch)
  }

  it("should order a model's routes lab first, then OpenRouter, keeping only configured providers", () => {
    const both = createAI({ openrouter: { apiKey: "k" }, anthropic: { apiKey: "k" } })
    const openRouterOnly = createAI({ openrouter: { apiKey: "k" } })

    expect({
      both: both.routesFor(HAIKU),
      openRouterOnly: openRouterOnly.routesFor(HAIKU),
      noDirectRoute: both.routesFor("anthropic/claude-fable-5.2"),
      pinned: both.routesFor("openrouter:anthropic/claude-haiku-5.5"),
      pinnedUnconfigured: openRouterOnly.routesFor("anthropic:claude-haiku-5-5"),
    }).toEqual({
      both: ["anthropic:claude-haiku-5-5", "openrouter:anthropic/claude-haiku-5.5"],
      openRouterOnly: ["openrouter:anthropic/claude-haiku-5.5"],
      noDirectRoute: ["openrouter:anthropic/claude-fable-5.2"],
      pinned: ["openrouter:anthropic/claude-haiku-5.5"],
      pinnedUnconfigured: [],
    })
  })

  it("should refuse a model the catalog does not list", () => {
    const ai = createAI({ openrouter: { apiKey: "k" } })
    expect(() => ai.resolveRoute("anthropic/claude-unknown")).toThrow(/not in models.yaml/)
    expect({
      routes: ai.routesFor("anthropic/claude-unknown"),
      runnable: ai.canRunModel("anthropic/claude-unknown"),
    }).toEqual({
      routes: [],
      runnable: false,
    })
  })

  it("should call the lab directly when its key is set and record the call against the model and the route used", async () => {
    for (const keys of [{ anthropic: { apiKey: "k" } }, {}]) {
      const requests: Array<{ url: string; body: any }> = []
      const recorded: Array<{ model: string; provider: string }> = []
      const fetchSpy = capture(requests)
      try {
        const ai = createAI({
          openrouter: { apiKey: "k" },
          ...keys,
          costRecorder: { recordUsage: async ({ model, provider }) => void recorded.push({ model, provider }) },
        })
        await ai.generateText({
          telemetry: { functionId: "test" },
          model: HAIKU,
          messages: [{ role: "user", content: "hi" }],
          context: TEST_COST_CONTEXT,
        })
      } finally {
        fetchSpy.mockRestore()
      }
      const direct = "anthropic" in keys
      expect({ urls: requests.map((r) => r.url), recorded }).toEqual({
        urls: [direct ? "https://api.anthropic.com/v1/messages" : "https://openrouter.ai/api/v1/chat/completions"],
        recorded: [{ model: HAIKU, provider: direct ? "anthropic" : "openrouter" }],
      })
    }
  })

  it("should send the same cache breakpoints to OpenRouter and to Anthropic", async () => {
    const cached = applyCacheBreakpoints({
      system: "You are Ariadne.",
      messages: [{ role: "user", content: "hi" }],
      modelString: HAIKU,
    })
    const requests: Array<{ url: string; body: any }> = []
    const fetchSpy = capture(requests)
    try {
      for (const keys of [{ anthropic: { apiKey: "k" } }, {}]) {
        const ai = createAI({ openrouter: { apiKey: "k" }, ...keys })
        await ai.generateTextWithTools({
          model: ai.getLanguageModel(HAIKU),
          modelString: HAIKU,
          messages: cached.messages,
          tools: {},
          telemetry: { functionId: "test" },
          context: TEST_COST_CONTEXT,
        })
      }
    } finally {
      fetchSpy.mockRestore()
    }
    const [anthropicBody, openRouterBody] = requests.map((r) => r.body)
    expect({
      anthropic: [anthropicBody.system[0].cache_control, anthropicBody.messages[0].content[0].cache_control],
      openrouter: [
        openRouterBody.messages[0].content[0].cache_control,
        openRouterBody.messages[1].content[0].cache_control,
      ],
    }).toEqual({
      anthropic: [{ type: "ephemeral" }, { type: "ephemeral" }],
      openrouter: [{ type: "ephemeral" }, { type: "ephemeral" }],
    })
  })
})

describe("applyCacheBreakpoints", () => {
  const ANTHROPIC = "openrouter:anthropic/claude-sonnet-5"

  const EPHEMERAL = { anthropic: { cacheControl: { type: "ephemeral" } } }

  const countCacheBlocks = (messages: unknown[]): number =>
    messages.reduce<number>((n, m) => {
      const msg = m as { role: string; content: unknown; providerOptions?: unknown }
      const parts = Array.isArray(msg.content) ? (msg.content as Array<{ providerOptions?: unknown }>) : null
      if (msg.providerOptions) return n + (msg.role === "tool" && parts ? parts.length : 1)
      if (!parts) return n
      return n + parts.filter((p) => p.providerOptions).length
    }, 0)

  it("moves the system prompt into messages and breaks on it plus the newest message", () => {
    const result = applyCacheBreakpoints({
      system: "You are Ariadne.",
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
      ],
      modelString: ANTHROPIC,
    })

    expect(result).toEqual({
      system: undefined,
      messages: [
        { role: "system", content: "You are Ariadne.", providerOptions: EPHEMERAL },
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello", providerOptions: EPHEMERAL },
      ],
    })
  })

  it("should also break at the end of the replayed history when the caller names its last message", () => {
    const historyTail = { role: "assistant" as const, content: "Kim did." }
    const result = applyCacheBreakpoints({
      system: "You are Ariadne.",
      messages: [{ role: "user", content: "who signed off?" }, historyTail, { role: "user", content: "when?" }],
      modelString: ANTHROPIC,
      breakpointAfter: historyTail,
    })

    expect(result.messages).toEqual([
      { role: "system", content: "You are Ariadne.", providerOptions: EPHEMERAL },
      { role: "user", content: "who signed off?" },
      { role: "assistant", content: "Kim did.", providerOptions: EPHEMERAL },
      { role: "user", content: "when?", providerOptions: EPHEMERAL },
    ])
  })

  it("marks one tool result, not the message, when a tool message fans out", () => {
    const toolResults = [
      {
        type: "tool-result",
        toolCallId: "c1",
        toolName: "update_user_settings",
        output: { type: "text", value: "ok" },
      },
      { type: "tool-result", toolCallId: "c2", toolName: "delegate_task", output: { type: "text", value: "ok" } },
      { type: "tool-result", toolCallId: "c3", toolName: "schedule_follow_up", output: { type: "text", value: "ok" } },
      { type: "tool-result", toolCallId: "c4", toolName: "save_memo", output: { type: "text", value: "ok" } },
    ]

    const result = applyCacheBreakpoints({
      system: "You are Ariadne.",
      messages: [{ role: "tool", content: toolResults } as never],
      modelString: ANTHROPIC,
    })

    const tool = result.messages.at(-1) as unknown as {
      providerOptions?: unknown
      content: Array<{ providerOptions?: unknown }>
    }
    expect(tool.providerOptions).toBeUndefined()
    expect(tool.content.map((p) => p.providerOptions)).toEqual([undefined, undefined, undefined, EPHEMERAL])
    expect(countCacheBlocks(result.messages)).toBe(2)
  })
})

describe("applyCacheBreakpoints — volatile system tail", () => {
  const ANTHROPIC = "openrouter:anthropic/claude-sonnet-5"
  const EPHEMERAL = { anthropic: { cacheControl: { type: "ephemeral" } } }

  it("never places the second breakpoint on the volatile message", () => {
    const result = applyCacheBreakpoints({
      system: "You are Ariadne.",
      volatileSystem: "## Current Time\n\n10:00",
      messages: [],
      modelString: ANTHROPIC,
    })

    expect(result.messages).toEqual([
      { role: "system", content: "You are Ariadne.", providerOptions: EPHEMERAL },
      { role: "system", content: "## Current Time\n\n10:00" },
    ])
  })

  it("should join volatileSystem into system when the provider takes no cache breakpoint", () => {
    const messages = [{ role: "user" as const, content: "hi" }]

    expect(
      applyCacheBreakpoints({
        system: "You are Ariadne.",
        volatileSystem: "## Current Time\n\n10:00",
        messages,
        modelString: "openrouter:openai/gpt-5.5",
      })
    ).toEqual({ system: "You are Ariadne.\n\n## Current Time\n\n10:00", messages })
  })
})
