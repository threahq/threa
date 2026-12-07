import { afterAll, describe, expect, test } from "bun:test"
import { Pool } from "pg"
import { loadConfig } from "./config"
import { createAIParts } from "./main-deps"

const base = { DATABASE_URL: "postgresql://synthetic/unused", OPENROUTER_API_KEY: "synthetic-key" }

describe("memory service AI configuration", () => {
  const unusedPool = new Pool({ connectionString: base.DATABASE_URL })

  afterAll(async () => {
    await unusedPool.end()
  })

  test("reads model overrides keyed by component path and the daily budget in micro-USD", () => {
    const config = loadConfig({
      ...base,
      MEMORY_MODEL_OVERRIDES: JSON.stringify({ "memo:memorizer": { modelId: "openrouter:openai/gpt-5.4-mini" } }),
      MEMORY_AI_DAILY_BUDGET_USD: "2.5",
    })
    expect(config.ai).toEqual({
      useStubAI: false,
      openrouterApiKey: "synthetic-key",
      anthropicApiKey: undefined,
      subqApiKey: undefined,
      openaiApiKey: undefined,
      typesafeApiKey: undefined,
      modelOverrides: { "memo:memorizer": { modelId: "openrouter:openai/gpt-5.4-mini" } },
      dailyBudgetMicroUsd: 2_500_000,
    })
  })

  test("refuses an unknown path or field, a temperature its component ignores, a bare model id and malformed JSON", () => {
    const load = (overrides: object | string) => () =>
      loadConfig({
        ...base,
        MEMORY_MODEL_OVERRIDES: typeof overrides === "string" ? overrides : JSON.stringify(overrides),
      })
    expect(load({ "memo:summarizer": { modelId: "openrouter:openai/gpt-6-luna" } })).toThrow("MEMORY_MODEL_OVERRIDES")
    expect(load({ "memo:classifier": { model: "openrouter:openai/gpt-6-luna" } })).toThrow("MEMORY_MODEL_OVERRIDES")
    expect(load({ "memo:reranker": { temperature: 0.5 } })).toThrow("MEMORY_MODEL_OVERRIDES.memo:reranker")
    expect(load({ decisions: { modelId: "jev-1.13.0" } })).toThrow(
      "MEMORY_MODEL_OVERRIDES.decisions.modelId: must be provider:model"
    )
    expect(load("{not json")).toThrow("MEMORY_MODEL_OVERRIDES: must be a JSON object")
    expect(load({ "memo:classifier": { temperature: 0.5 } })()).toMatchObject({
      ai: { modelOverrides: { "memo:classifier": { temperature: 0.5 } } },
    })
  })

  const partsWith = (env: Record<string, string>, overrides: Record<string, string>) =>
    createAIParts(
      loadConfig({
        DATABASE_URL: base.DATABASE_URL,
        ...env,
        MEMORY_MODEL_OVERRIDES: JSON.stringify(
          Object.fromEntries(Object.entries(overrides).map(([path, modelId]) => [path, { modelId }]))
        ),
      }).ai,
      unusedPool
    )
  const onOpenRouter = (path: string, modelId: string) => partsWith(base, { [path]: modelId })

  test("refuses at boot a model nothing here can run and price, or one whose provider has no key", async () => {
    await expect(onOpenRouter("boundary-extraction", "openrouter:synthetic/not-a-model")).rejects.toThrow(
      `"boundary-extraction" names openrouter:synthetic/not-a-model, which is neither in the model registry nor priced for a direct provider`
    )
    await expect(onOpenRouter("memo:classifier", "anthropic:claude-fable-5-1")).rejects.toThrow(
      `"memo:classifier" names anthropic:claude-fable-5-1, which is neither`
    )
    await expect(onOpenRouter("memo:classifier", "subq:subq-savant-1.4")).rejects.toThrow(
      `"memo:classifier" runs subq:subq-savant-1.4, which needs SUBQ_API_KEY`
    )
    await expect(partsWith({}, {})).rejects.toThrow(
      `"boundary-extraction" runs openrouter:openai/gpt-6-luna, which needs OPENROUTER_API_KEY`
    )
  })

  test("refuses at boot a model of the wrong kind for its path", async () => {
    const refusals = [
      ["embedding", "openrouter:openai/gpt-5.4-mini", "language", "embedding"],
      ["memo:classifier", "openrouter:openai/text-embedding-3-small", "embedding", "language"],
      ["memo:reranker", "openai:text-embedding-3-small", "embedding", "language"],
      ["decisions", "openai:text-embedding-3-small", "embedding", "decisions or language"],
      ["search:refine", "typesafe:jev-1.13.0", "decisions", "language"],
    ]
    for (const [path, modelId, kind, expected] of refusals) {
      await expect(onOpenRouter(path!, modelId!)).rejects.toThrow(
        `"${path}" names ${modelId}, of kind ${kind}; this path takes kind ${expected}`
      )
    }
  })

  test("builds every part on the three direct keys alone, and refuses when one is missing, naming the path", async () => {
    const keys = {
      ANTHROPIC_API_KEY: "synthetic-anthropic-key",
      TYPESAFE_API_KEY: "synthetic-typesafe-key",
      OPENAI_API_KEY: "synthetic-openai-key",
    }
    const allDirect = {
      "boundary-extraction": "anthropic:claude-haiku-5-5",
      "memo:classifier": "anthropic:claude-haiku-5-5",
      "memo:memorizer": "anthropic:claude-haiku-5-5",
      "memo:reranker": "anthropic:claude-haiku-5-5",
      "search:expansion": "anthropic:claude-haiku-5-5",
      "search:refine": "anthropic:claude-haiku-5-5",
      decisions: "typesafe:jev-1.13.0",
      embedding: "openai:text-embedding-3-small",
    }
    const { TYPESAFE_API_KEY: _typesafe, ...withoutTypesafe } = keys
    const { OPENAI_API_KEY: _openai, ...withoutOpenai } = keys
    const { ANTHROPIC_API_KEY: _anthropic, ...withoutAnthropic } = keys

    await expect(partsWith(keys, allDirect)).resolves.toBeDefined()
    await expect(partsWith(withoutTypesafe, allDirect)).rejects.toThrow(
      `"decisions" runs typesafe:jev-1.13.0, which needs TYPESAFE_API_KEY`
    )
    await expect(partsWith(withoutOpenai, allDirect)).rejects.toThrow(
      `"embedding" runs openai:text-embedding-3-small, which needs OPENAI_API_KEY`
    )
    await expect(partsWith(withoutAnthropic, allDirect)).rejects.toThrow(
      `"boundary-extraction" runs anthropic:claude-haiku-5-5, which needs ANTHROPIC_API_KEY`
    )
  })

  test("takes a language model on the decisions path, and names its key when that is unset", async () => {
    const onLuna = {
      "boundary-extraction": "openai:gpt-6-luna",
      "memo:classifier": "openai:gpt-6-luna",
      "memo:memorizer": "openai:gpt-6-luna",
      "memo:reranker": "openai:gpt-6-luna",
      "search:expansion": "openai:gpt-6-luna",
      "search:refine": "openai:gpt-6-luna",
      embedding: "openai:text-embedding-3-small",
    }
    const openaiOnly = { OPENAI_API_KEY: "synthetic-openai-key" }

    await expect(partsWith(openaiOnly, { ...onLuna, decisions: "openai:gpt-6-luna" })).resolves.toBeDefined()
    await expect(partsWith(openaiOnly, { ...onLuna, decisions: "anthropic:claude-haiku-5-5" })).rejects.toThrow(
      `"decisions" runs anthropic:claude-haiku-5-5, which needs ANTHROPIC_API_KEY`
    )
  })
})

describe("memory service sign-in configuration", () => {
  const signIn = (env: { MEMORY_PUBLIC_URL?: string; SIGN_IN_URL?: string }) => loadConfig({ ...base, ...env }).connect

  test("is off with neither variable, and on with both, the public URL reduced to its origin", () => {
    expect([
      signIn({}),
      signIn({
        MEMORY_PUBLIC_URL: "https://memory.example.test/",
        SIGN_IN_URL: "https://bridge.example.test/slack/connect",
      }),
      signIn({ MEMORY_PUBLIC_URL: "http://localhost:3030", SIGN_IN_URL: "http://127.0.0.1:3040/slack/connect" }),
    ]).toEqual([
      null,
      { publicUrl: "https://memory.example.test", signInUrl: "https://bridge.example.test/slack/connect" },
      { publicUrl: "http://localhost:3030", signInUrl: "http://127.0.0.1:3040/slack/connect" },
    ])
  })

  test("refuses one variable without the other, plain http off this machine, and a public URL with a path", () => {
    const secure = { MEMORY_PUBLIC_URL: "https://memory.example.test", SIGN_IN_URL: "https://bridge.example.test/c" }
    expect(() => signIn({ MEMORY_PUBLIC_URL: secure.MEMORY_PUBLIC_URL })).toThrow(
      "SIGN_IN_URL: required when MEMORY_PUBLIC_URL is set"
    )
    expect(() => signIn({ SIGN_IN_URL: secure.SIGN_IN_URL })).toThrow(
      "MEMORY_PUBLIC_URL: required when SIGN_IN_URL is set"
    )
    expect(() => signIn({ ...secure, MEMORY_PUBLIC_URL: "http://memory.example.test" })).toThrow(
      "MEMORY_PUBLIC_URL: must use https"
    )
    expect(() => signIn({ ...secure, SIGN_IN_URL: "http://bridge.example.test/c" })).toThrow(
      "SIGN_IN_URL: must use https"
    )
    expect(() => signIn({ ...secure, MEMORY_PUBLIC_URL: "https://memory.example.test/memory" })).toThrow(
      "MEMORY_PUBLIC_URL: must be an origin"
    )
  })
})
