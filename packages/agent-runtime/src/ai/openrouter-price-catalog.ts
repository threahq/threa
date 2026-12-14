import { z } from "zod"
import { logger } from "../logger"
import { localModelPrice, parseModelId } from "./ai"

export type ModelPrice = { inputPerMTok: number; outputPerMTok: number }

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"
const HOUR_MS = 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 30_000

const perTokenPrice = z.string().transform((value, ctx) => {
  const n = Number(value)
  if (value.trim() === "" || !Number.isFinite(n) || n < 0) {
    ctx.addIssue({ code: "custom", message: "invalid price" })
    return z.NEVER
  }
  return Number((n * 1_000_000).toFixed(9))
})

const modelEntrySchema = z.object({
  id: z.string().min(1),
  pricing: z.object({ prompt: perTokenPrice, completion: perTokenPrice }),
})

const responseSchema = z.object({ data: z.array(z.unknown()) })

export interface OpenRouterPriceCatalogOptions {
  fetch?: typeof fetch
  refreshIntervalMs?: number
  setInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (handle: unknown) => void
}

export class OpenRouterPriceCatalog {
  private prices: ReadonlyMap<string, ModelPrice> | null = null
  private timer: unknown = null
  private readonly fetchFn: typeof fetch
  private readonly refreshIntervalMs: number
  private readonly setIntervalFn: (fn: () => void, ms: number) => unknown
  private readonly clearIntervalFn: (handle: unknown) => void

  constructor(options: OpenRouterPriceCatalogOptions = {}) {
    this.fetchFn = options.fetch ?? fetch
    this.refreshIntervalMs = options.refreshIntervalMs ?? HOUR_MS
    this.setIntervalFn = options.setInterval ?? ((fn, ms) => setInterval(fn, ms))
    this.clearIntervalFn =
      options.clearInterval ?? ((handle) => clearInterval(handle as ReturnType<typeof setInterval>))
  }

  start(): void {
    if (this.timer !== null) return
    this.timer = this.setIntervalFn(() => void this.refresh(), this.refreshIntervalMs)
    void this.refresh()
  }

  stop(): void {
    if (this.timer === null) return
    this.clearIntervalFn(this.timer)
    this.timer = null
  }

  getPrice(modelId: string): ModelPrice | null {
    const { provider, modelId: openRouterId } = parseModelId(modelId)
    if (provider !== "openrouter") return null
    return this.prices?.get(openRouterId) ?? null
  }

  async refresh(): Promise<void> {
    try {
      const response = await this.fetchFn(OPENROUTER_MODELS_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
      if (!response.ok) throw new Error(`OpenRouter models request failed with status ${response.status}`)
      const { data } = responseSchema.parse(await response.json())
      const prices = new Map<string, ModelPrice>()
      for (const raw of data) {
        const entry = modelEntrySchema.safeParse(raw)
        if (!entry.success) continue
        prices.set(entry.data.id, {
          inputPerMTok: entry.data.pricing.prompt,
          outputPerMTok: entry.data.pricing.completion,
        })
      }
      this.prices = prices
    } catch (error) {
      logger.warn(
        { error, hasSnapshot: this.prices !== null },
        "OpenRouter price refresh failed; keeping last snapshot"
      )
    }
  }
}

export function modelPrice(modelId: string, catalog: OpenRouterPriceCatalog): ModelPrice | null {
  const { provider, modelId: providerModelId } = parseModelId(modelId)
  if (provider === "openrouter") return catalog.getPrice(modelId)
  return localModelPrice(provider, providerModelId)
}
