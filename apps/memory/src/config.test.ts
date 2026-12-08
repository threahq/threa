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
})

describe("memory service sign-in configuration", () => {
  const signIn = (env: { MEMORY_PUBLIC_URL?: string; SIGN_IN_URL?: string }) => loadConfig({ ...base, ...env }).connect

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
