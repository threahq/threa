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
      modelOverrides: { "memo:memorizer": { modelId: "openrouter:openai/gpt-5.4-mini" } },
      dailyBudgetMicroUsd: 2_500_000,
    })
  })

  test("refuses an unknown component path, an unknown field and malformed JSON", () => {
    const load = (overrides: string) => () => loadConfig({ ...base, MEMORY_MODEL_OVERRIDES: overrides })
    expect(load(JSON.stringify({ "memo:summarizer": { modelId: "openrouter:openai/gpt-6-luna" } }))).toThrow(
      "MEMORY_MODEL_OVERRIDES"
    )
    expect(load(JSON.stringify({ "memo:classifier": { model: "openrouter:openai/gpt-6-luna" } }))).toThrow(
      "MEMORY_MODEL_OVERRIDES"
    )
    expect(load("{not json")).toThrow("MEMORY_MODEL_OVERRIDES: must be a JSON object")
  })

  test("refuses at boot a model outside the registry, or one whose provider has no key", async () => {
    const partsWith = (path: string, modelId: string) =>
      createAIParts(
        loadConfig({ ...base, MEMORY_MODEL_OVERRIDES: JSON.stringify({ [path]: { modelId } }) }).ai,
        unusedPool
      )
    await expect(partsWith("boundary-extraction", "openrouter:synthetic/not-a-model")).rejects.toThrow(
      "not in the model registry"
    )
    await expect(partsWith("memo:classifier", "subq:subq-savant-1.4")).rejects.toThrow("has no API key configured")
  })

  test("refuses at boot a chat model on the embedding path and an embedding model anywhere else", async () => {
    const partsWith = (path: string, modelId: string) =>
      createAIParts(
        loadConfig({ ...base, MEMORY_MODEL_OVERRIDES: JSON.stringify({ [path]: { modelId } }) }).ai,
        unusedPool
      )
    await expect(partsWith("embedding", "openrouter:openai/gpt-5.4-mini")).rejects.toThrow(
      `"embedding" names openrouter:openai/gpt-5.4-mini, which is not an embedding model`
    )
    await expect(partsWith("memo:classifier", "openrouter:openai/text-embedding-3-small")).rejects.toThrow(
      `"memo:classifier" names openrouter:openai/text-embedding-3-small, an embedding model`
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
