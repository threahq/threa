import { describe, expect, test } from "bun:test"
import { OpenRouterPriceCatalog, modelPrice } from "./openrouter-price-catalog"

const body = {
  data: [
    { id: "anthropic/claude-haiku-5.5", pricing: { prompt: "0.0000001", completion: "0.0000005" } },
    { id: "broken/model", pricing: { prompt: "not-a-number", completion: "0.1" } },
    { id: "missing/pricing" },
  ],
}

function fakeFetch(responses: Array<() => Response>): typeof fetch {
  let call = 0
  return (async () => responses[Math.min(call++, responses.length - 1)]!()) as unknown as typeof fetch
}

const ok = () => Response.json(body)
const fail = () => new Response("down", { status: 503 })

describe("OpenRouterPriceCatalog", () => {
  test("returns null before the first successful refresh", async () => {
    const catalog = new OpenRouterPriceCatalog({ fetch: fakeFetch([fail]) })
    expect(catalog.getPrice("openrouter:anthropic/claude-haiku-5.5")).toBeNull()
    await catalog.refresh()
    expect(catalog.getPrice("openrouter:anthropic/claude-haiku-5.5")).toBeNull()
  })

  test("parses per-token prices into per-1M numbers and skips malformed entries", async () => {
    const catalog = new OpenRouterPriceCatalog({ fetch: fakeFetch([ok]) })
    await catalog.refresh()
    expect(catalog.getPrice("openrouter:anthropic/claude-haiku-5.5")).toEqual({ inputPerMTok: 0.1, outputPerMTok: 0.5 })
    expect(catalog.getPrice("openrouter:broken/model")).toBeNull()
    expect(catalog.getPrice("openrouter:missing/pricing")).toBeNull()
    expect(catalog.getPrice("openrouter:unknown/model")).toBeNull()
  })

  test("a failed refresh keeps the last good snapshot", async () => {
    const catalog = new OpenRouterPriceCatalog({ fetch: fakeFetch([ok, fail]) })
    await catalog.refresh()
    await catalog.refresh()
    expect(catalog.getPrice("openrouter:anthropic/claude-haiku-5.5")).toEqual({ inputPerMTok: 0.1, outputPerMTok: 0.5 })
  })

  test("start schedules refreshes and stop clears the timer", () => {
    const handle = Symbol("timer")
    const scheduled: number[] = []
    const cleared: unknown[] = []
    const catalog = new OpenRouterPriceCatalog({
      fetch: fakeFetch([ok]),
      refreshIntervalMs: 1234,
      setInterval: (_fn, ms) => (scheduled.push(ms), handle),
      clearInterval: (h) => cleared.push(h),
    })
    catalog.start()
    expect(scheduled).toEqual([1234])
    catalog.stop()
    expect(cleared).toEqual([handle])
  })
})

describe("modelPrice", () => {
  test("prices direct providers from local tables, OpenRouter from the catalog, others as null", async () => {
    const catalog = new OpenRouterPriceCatalog({ fetch: fakeFetch([ok]) })
    await catalog.refresh()
    expect(modelPrice("subq:subq-savant-1.4", catalog)).toEqual({ inputPerMTok: 0.1, outputPerMTok: 0.5 })
    expect(modelPrice("openrouter:anthropic/claude-haiku-5.5", catalog)).toEqual({
      inputPerMTok: 0.1,
      outputPerMTok: 0.5,
    })
    expect(modelPrice("subq:unknown", catalog)).toBeNull()
    expect(modelPrice("mystery:model", catalog)).toBeNull()
  })
})
