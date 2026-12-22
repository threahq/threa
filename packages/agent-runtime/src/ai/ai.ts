import {
  generateText as aiGenerateText,
  generateObject as aiGenerateObject,
  embed as aiEmbed,
  embedMany as aiEmbedMany,
} from "ai"
import type { AISpendDenialReason } from "@threahq/types"
import type { Embedding, LanguageModel, EmbeddingModel, ModelMessage, Tool } from "ai"
import type { z } from "zod"
import { createOpenRouter } from "@openrouter/ai-sdk-provider"
import { createOpenAI } from "@ai-sdk/openai"
import { createAnthropic } from "@ai-sdk/anthropic"
import { stripMarkdownFences } from "./text-utils"
import { AISpendDeniedError } from "./errors"
import {
  DECISIONS_ENDPOINTS,
  isDecisionsModel,
  requestDecisions,
  type DecisionQuestion,
  type DecisionsResult,
} from "./decisions"
import { createModelRegistry, type ModelRegistry } from "./model-registry"
import type { ModelPrice } from "./openrouter-price-catalog"
import { logger } from "../logger"

export interface ParsedModel {
  provider: string
  modelId: string
  modelProvider: string
  modelName: string
}

export type AIOrigin = "system" | "user"

export interface CostRecorder {
  recordUsage(params: {
    workspaceId: string
    userId?: string
    sessionId?: string
    functionId: string
    model: string
    provider: string
    origin: AIOrigin
    usage: UsageWithCost
    latencyMs?: number
    metadata?: Record<string, unknown>
  }): Promise<void>
}

export interface AccessLogSink {
  record(event: {
    functionId: string
    provider: string
    modelId: string
    context: CostContext
    metadata?: Record<string, unknown>
  }): void | Promise<void>
}

export interface AIConfig {
  openrouter?: { apiKey: string }
  anthropic?: { apiKey: string }
  subq?: { apiKey: string }
  openai?: { apiKey: string }
  typesafe?: { apiKey: string }
  defaults?: {
    repair?: RepairFunction
  }
  costRecorder?: CostRecorder
  spendGate?: SpendGate
  beforeCall?: (functionId: string) => void
  accessLogSink?: AccessLogSink
}

export type TelemetryMetadataValue = string | number | boolean | undefined | ReadonlyArray<{ type: string; id: string }>

export interface TelemetryConfig {
  functionId: string
  metadata?: Record<string, TelemetryMetadataValue>
}

export interface CostContext {
  workspaceId: string
  userId?: string
  sessionId?: string
  origin?: AIOrigin
}

export type SpendDecision = { allowed: true } | { allowed: false; reason: AISpendDenialReason }

export interface SpendAdmissionRequest {
  workspaceId: string
  userId?: string
  functionId: string
}

export interface SpendGate {
  admit(request: SpendAdmissionRequest): Promise<SpendDecision>
}

export type MessageRole = "system" | "user" | "assistant"

export interface TextContentPart {
  type: "text"
  text: string
}

export interface FileContentPart {
  type: "file"
  data: string | Uint8Array | Buffer | ArrayBuffer | URL
  mediaType: string
}

export type MessageContent = string | (TextContentPart | FileContentPart)[]

export interface Message {
  role: MessageRole
  content: MessageContent
}

export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh"

export interface GenerateTextOptions {
  model: string
  messages: Message[]
  maxTokens?: number
  temperature?: number
  reasoningEffort?: ReasoningEffort
  telemetry: TelemetryConfig
  context: CostContext
  abortSignal?: AbortSignal
}

export interface GenerateTextWithToolsOptions {
  model: LanguageModel
  modelString: string
  system?: string
  volatileSystem?: string
  messages: ModelMessage[]
  tools?: Record<string, Tool<any, any>>
  maxTokens?: number
  temperature?: number
  telemetry: TelemetryConfig
  context: CostContext
  abortSignal?: AbortSignal
  maxRetries?: number
  cachePrefix?: boolean
  cacheBreakpointAfter?: ModelMessage
}

export interface GenerateTextWithToolsResult {
  text: string
  toolCalls: Array<{ toolCallId: string; toolName: string; input: unknown }>
  response: { messages: ModelMessage[] }
  usage?: UsageWithCost
}

export interface GenerateObjectOptions<T extends z.ZodType> {
  model: string
  schema: T
  messages: Message[]
  maxTokens?: number
  temperature?: number
  reasoningEffort?: ReasoningEffort
  repair?: RepairFunction | false
  telemetry: TelemetryConfig
  context: CostContext
  abortSignal?: AbortSignal
}

export interface GenerateDecisionsOptions {
  model: string
  state: unknown
  questions: Record<string, DecisionQuestion>
  telemetry: TelemetryConfig
  context: CostContext
  abortSignal?: AbortSignal
}

export interface EmbedOptions {
  model: string
  value: string
  telemetry: TelemetryConfig
  context: CostContext
  abortSignal?: AbortSignal
}

export interface EmbedManyOptions {
  model: string
  values: string[]
  telemetry: TelemetryConfig
  context: CostContext
  abortSignal?: AbortSignal
}

type GenerateTextResponse = Awaited<ReturnType<typeof aiGenerateText>>
type EmbedResponse = Awaited<ReturnType<typeof aiEmbed>>
type EmbedManyResponse = Awaited<ReturnType<typeof aiEmbedMany>>

export interface UsageWithCost {
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  cachedPromptTokens?: number
  reasoningTokens?: number
  cost?: number
}

export interface TextResult {
  value: string
  response: GenerateTextResponse
  usage: UsageWithCost
}

export interface ObjectResult<T> {
  value: T
  response: {
    usage: {
      readonly promptTokens?: number
      readonly completionTokens?: number
      readonly totalTokens?: number
    }
  }
  usage: UsageWithCost
}

export interface SingleEmbedResult {
  value: Embedding
  response: EmbedResponse
  usage: UsageWithCost
}

export interface ManyEmbedResult {
  value: Embedding[]
  response: EmbedManyResponse
  usage: UsageWithCost
}

export type RepairFunction = (args: { text: string }) => Promise<string> | string

export interface AI {
  generateText(options: GenerateTextOptions): Promise<TextResult>
  generateTextWithTools(options: GenerateTextWithToolsOptions): Promise<GenerateTextWithToolsResult>
  generateObject<T extends z.ZodType>(options: GenerateObjectOptions<T>): Promise<ObjectResult<z.infer<T>>>
  generateDecisions(options: GenerateDecisionsOptions): Promise<DecisionsResult>

  embed(options: EmbedOptions): Promise<SingleEmbedResult>
  embedMany(options: EmbedManyOptions): Promise<ManyEmbedResult>

  getLanguageModel(modelString: string): LanguageModel
  getEmbeddingModel(modelString: string): EmbeddingModel
  canRunModel(modelString: string): boolean
  routesFor(modelString: string): string[]
  resolveRoute(modelString: string): string

  parseModel(modelString: string): ParsedModel
}

const PROVIDERS_REQUIRING_CACHE_BREAKPOINTS = new Set(["anthropic", "google"])

export function providerRequiresCacheBreakpoints(modelProvider: string): boolean {
  return PROVIDERS_REQUIRING_CACHE_BREAKPOINTS.has(modelProvider)
}

function withCacheControl(existing?: ModelMessage["providerOptions"]): ModelMessage["providerOptions"] {
  return {
    ...existing,
    anthropic: { ...existing?.anthropic, cacheControl: { type: "ephemeral" } },
  }
}

export function applyCacheBreakpoints(params: {
  system?: string
  volatileSystem?: string
  messages: ModelMessage[]
  modelString?: string
  breakpointAfter?: ModelMessage
}): {
  system?: string
  messages: ModelMessage[]
} {
  const { system, volatileSystem, messages, modelString, breakpointAfter } = params
  if (!modelString || !providerRequiresCacheBreakpoints(labOf(modelString))) {
    const joined = [system, volatileSystem].filter(Boolean).join("\n\n")
    return { system: joined || undefined, messages }
  }

  const out: ModelMessage[] = []
  if (system) {
    out.push({ role: "system", content: system, providerOptions: withCacheControl() })
  }
  if (volatileSystem) {
    out.push({ role: "system", content: volatileSystem })
  }
  out.push(...messages.map((message) => (message === breakpointAfter ? markOneCacheBlock(message) : message)))

  const last = messages.length > 0 ? out.at(-1) : undefined
  if (last) {
    out[out.length - 1] = markOneCacheBlock(last)
  }

  return { system: undefined, messages: out }
}

function markOneCacheBlock(message: ModelMessage): ModelMessage {
  const parts = message.content
  if (message.role !== "tool" || !Array.isArray(parts) || parts.length === 0) {
    return { ...message, providerOptions: withCacheControl(message.providerOptions) } as ModelMessage
  }

  const results = parts as Array<{ providerOptions?: ModelMessage["providerOptions"] }>
  const marked = results.map((part, index) =>
    index === results.length - 1 ? { ...part, providerOptions: withCacheControl(part.providerOptions) } : part
  )
  return { ...message, content: marked } as ModelMessage
}

export function isRoute(modelString: string): boolean {
  return modelString.includes(":")
}

function labOf(modelString: string): string {
  return isRoute(modelString) ? parseModelId(modelString).modelProvider : modelString.slice(0, modelString.indexOf("/"))
}

const ROUTE_PRIORITY: readonly string[] = ["lab", "openrouter"]

function routeRank(provider: string, lab: string): number {
  const rank = ROUTE_PRIORITY.indexOf(provider === lab ? "lab" : provider)
  return rank === -1 ? ROUTE_PRIORITY.length : rank
}

export function parseModelId(providerModelString: string): ParsedModel {
  const colonIndex = providerModelString.indexOf(":")
  if (colonIndex === -1) {
    throw new Error(`Invalid provider:model format: "${providerModelString}". Expected format: "provider:model_id"`)
  }

  const provider = providerModelString.slice(0, colonIndex)
  const modelId = providerModelString.slice(colonIndex + 1)

  if (!provider || !modelId) {
    throw new Error(`Invalid provider:model format: "${providerModelString}". Both provider and model_id are required.`)
  }

  let modelProvider = provider
  let modelName = modelId

  if (modelId.includes("/")) {
    const slashIndex = modelId.indexOf("/")
    modelProvider = modelId.slice(0, slashIndex)
    modelName = modelId.slice(slashIndex + 1)
  }

  return { provider, modelId, modelProvider, modelName }
}

export function extractUsageWithCost(response: {
  usage?:
    | {
        promptTokens?: number
        completionTokens?: number
        totalTokens?: number
        outputTokenDetails?: { reasoningTokens?: number }
      }
    | { tokens?: number }
  providerMetadata?: {
    openrouter?: {
      usage?: {
        cost?: number
        totalTokens?: number
        promptTokens?: number
        completionTokens?: number
        promptTokensDetails?: { cachedTokens?: number }
        completionTokensDetails?: { reasoningTokens?: number }
      }
    }
  }
}): UsageWithCost {
  const usage = response.usage ?? {}
  const openrouterUsage = response.providerMetadata?.openrouter?.usage

  if ("tokens" in usage && usage.tokens !== undefined) {
    return { totalTokens: usage.tokens, cost: openrouterUsage?.cost }
  }

  const langUsage = usage as {
    promptTokens?: number
    completionTokens?: number
    totalTokens?: number
    outputTokenDetails?: { reasoningTokens?: number }
  }
  return {
    promptTokens: openrouterUsage?.promptTokens ?? langUsage.promptTokens,
    completionTokens: openrouterUsage?.completionTokens ?? langUsage.completionTokens,
    totalTokens: openrouterUsage?.totalTokens ?? langUsage.totalTokens,
    cachedPromptTokens: openrouterUsage?.promptTokensDetails?.cachedTokens,
    reasoningTokens:
      langUsage.outputTokenDetails?.reasoningTokens ?? openrouterUsage?.completionTokensDetails?.reasoningTokens,
    cost: openrouterUsage?.cost,
  }
}

const LUNA = "openrouter:openai/gpt-6-luna"

function reasoningProviderOptions(model: string, effort: ReasoningEffort): ModelMessage["providerOptions"] {
  if (parseModelId(model).provider !== "openrouter") {
    throw new Error(`reasoningEffort is only supported for OpenRouter models (${model})`)
  }
  return { openrouter: { reasoning: { effort, exclude: true } } }
}

function generationProviderOptions(model: string, effort?: ReasoningEffort): ModelMessage["providerOptions"] {
  if (model === LUNA && !effort) return { openai: { store: false } }
  if (effort) return reasoningProviderOptions(model, effort)
  return undefined
}

type TokenPrice = { input: number; output: number; cacheRead: number; cacheWrite: number }

const ANTHROPIC_PRICES: Record<string, TokenPrice> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
}

const SUBQ_PRICES: Record<string, TokenPrice> = {
  "subq-savant-1.5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.1 },
  "subq-savant-1.4": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.1 },
}

const OPENAI_LANGUAGE_PRICES: Record<string, TokenPrice> = {
  "gpt-6-luna": { input: 0.125, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
}

const OPENAI_EMBEDDING_PRICES: Record<string, TokenPrice> = {
  "text-embedding-3-small": { input: 0.02, output: 0, cacheRead: 0.02, cacheWrite: 0.02 },
}

const TYPESAFE_PRICES: Record<string, TokenPrice> = {
  "jev-1.13.0": { input: 0.042, output: 0, cacheRead: 0.042, cacheWrite: 0.042 },
}

export type ModelKind = "language" | "embedding" | "decisions"

const LOCAL_PRICES: ReadonlyArray<{ provider: string; kind: ModelKind; models: Record<string, TokenPrice> }> = [
  { provider: "anthropic", kind: "language", models: ANTHROPIC_PRICES },
  { provider: "subq", kind: "language", models: SUBQ_PRICES },
  { provider: "openai", kind: "language", models: OPENAI_LANGUAGE_PRICES },
  { provider: "openai", kind: "embedding", models: OPENAI_EMBEDDING_PRICES },
  { provider: "typesafe", kind: "decisions", models: TYPESAFE_PRICES },
]

export function directModelIds(): string[] {
  return LOCAL_PRICES.flatMap(({ provider, models }) => Object.keys(models).map((modelId) => `${provider}:${modelId}`))
}

const isLocallyPriced = (provider: string) => LOCAL_PRICES.some((table) => table.provider === provider)

function localPriceEntry(provider: string, modelId: string): { kind: ModelKind; price: TokenPrice } | undefined {
  const table = LOCAL_PRICES.find((entry) => entry.provider === provider && Object.hasOwn(entry.models, modelId))
  return table && { kind: table.kind, price: table.models[modelId]! }
}

export function localModelPrice(provider: string, modelId: string): ModelPrice | null {
  const entry = localPriceEntry(provider, modelId)
  return entry ? { inputPerMTok: entry.price.input, outputPerMTok: entry.price.output } : null
}

function localPrice(provider: string, modelId: string) {
  const entry = localPriceEntry(provider, modelId)
  if (!entry) {
    throw new Error(
      `No price for ${provider} model "${modelId}". Add it to the price tables in packages/agent-runtime/src/ai/ai.ts so its usage is costed.`
    )
  }
  return entry.price
}

export function modelKind(modelString: string, registry: ModelRegistry): ModelKind | undefined {
  if (!isRoute(modelString)) {
    if (registry.isChatModel(modelString)) return "language"
    if (registry.supportsOutputModality(modelString, "embedding")) return "embedding"
    return undefined
  }
  const { provider, modelId } = parseModelId(modelString)
  if (isLocallyPriced(provider)) return localPriceEntry(provider, modelId)?.kind
  if (provider !== "openrouter") return undefined
  if (isDecisionsModel(modelString)) return "decisions"
  if (registry.isChatModel(modelString)) return "language"
  if (registry.supportsOutputModality(modelString, "embedding")) return "embedding"
  return undefined
}

export function acceptsTemperature(modelString: string): boolean {
  const { provider } = parseModelId(modelString)
  return provider !== "subq" && provider !== "openai"
}

const temperatureFor = (modelString: string, temperature: number | undefined) =>
  acceptsTemperature(modelString) ? temperature : undefined

function locallyPricedUsage(
  modelString: string,
  response: {
    usage?: {
      inputTokens?: number
      outputTokens?: number
      totalTokens?: number
      inputTokenDetails?: { noCacheTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number }
      outputTokenDetails?: { reasoningTokens?: number }
    }
  }
): UsageWithCost {
  const usage = response.usage
  if (typeof usage?.inputTokens !== "number" || typeof usage.outputTokens !== "number") {
    throw new Error(`The provider did not return token usage for ${modelString}`)
  }
  const { provider, modelId } = parseModelId(modelString)
  const price = localPrice(provider, modelId)
  const cacheRead = usage.inputTokenDetails?.cacheReadTokens ?? 0
  const cacheWrite = usage.inputTokenDetails?.cacheWriteTokens ?? 0
  const uncached = usage.inputTokenDetails?.noCacheTokens ?? usage.inputTokens - cacheRead - cacheWrite
  const cost =
    (uncached * price.input +
      cacheRead * price.cacheRead +
      cacheWrite * price.cacheWrite +
      usage.outputTokens * price.output) /
    1_000_000
  return {
    promptTokens: usage.inputTokens,
    completionTokens: usage.outputTokens,
    totalTokens: usage.totalTokens ?? usage.inputTokens + usage.outputTokens,
    cachedPromptTokens: cacheRead,
    reasoningTokens: usage.outputTokenDetails?.reasoningTokens,
    cost,
  }
}

function lunaUsage(response: {
  response?: { body?: unknown }
  usage?: unknown
  providerMetadata?: unknown
}): UsageWithCost {
  const usage = (
    response.response?.body as
      | {
          usage?: {
            cost?: unknown
            input_tokens?: number
            output_tokens?: number
            total_tokens?: number
            input_tokens_details?: { cached_tokens?: number }
            output_tokens_details?: { reasoning_tokens?: number }
          }
        }
      | undefined
  )?.usage
  if (typeof usage?.cost !== "number" || !Number.isFinite(usage.cost)) {
    throw new Error("OpenRouter Responses did not return exact usage.cost for GPT-6 Luna")
  }
  if (
    typeof usage.input_tokens !== "number" ||
    typeof usage.output_tokens !== "number" ||
    typeof usage.total_tokens !== "number"
  ) {
    throw new Error("OpenRouter Responses did not return exact token usage for GPT-6 Luna")
  }
  return {
    promptTokens: usage.input_tokens,
    completionTokens: usage.output_tokens,
    totalTokens: usage.total_tokens,
    cachedPromptTokens: usage.input_tokens_details?.cached_tokens,
    reasoningTokens: usage.output_tokens_details?.reasoning_tokens,
    cost: usage.cost,
  }
}

export function createAI(config: AIConfig): AI {
  const providers = {
    openrouter: config.openrouter ? createOpenRouter({ apiKey: config.openrouter.apiKey }) : null,
    luna: config.openrouter
      ? createOpenAI({ apiKey: config.openrouter.apiKey, baseURL: "https://openrouter.ai/api/v1" })
      : null,
    anthropic: config.anthropic ? createAnthropic({ apiKey: config.anthropic.apiKey }) : null,
    subq: config.subq ? createOpenAI({ apiKey: config.subq.apiKey, baseURL: "https://api.subq.ai/v1" }) : null,
    openai: config.openai ? createOpenAI({ apiKey: config.openai.apiKey }) : null,
  }
  const providerKeys = new Map(
    Object.entries({
      openrouter: config.openrouter,
      anthropic: config.anthropic,
      subq: config.subq,
      openai: config.openai,
      typesafe: config.typesafe,
    })
  )
  const registry = createModelRegistry()
  const configured = (route: string) => providerKeys.get(parseModelId(route).provider) !== undefined

  function routesFor(modelString: string): string[] {
    if (isRoute(modelString)) return configured(modelString) ? [modelString] : []
    const routes = registry.getRoutes(modelString)
    const lab = registry.getLab(modelString)
    return routes
      .filter(({ route }) => configured(route))
      .sort((a, b) => routeRank(a.provider, lab) - routeRank(b.provider, lab))
      .map(({ route }) => route)
  }

  function resolveRoute(modelString: string): string {
    if (isRoute(modelString)) return modelString
    const [route] = routesFor(modelString)
    if (!registry.getCapabilities(modelString))
      throw new Error(`Unknown model "${modelString}": it is not in models.yaml`)
    if (!route) throw new Error(`No provider is configured for any route of ${modelString}`)
    return route
  }

  function usageFor(modelString: string, response: Parameters<typeof extractUsageWithCost>[0]): UsageWithCost {
    return isLocallyPriced(parseModelId(modelString).provider)
      ? locallyPricedUsage(modelString, response as Parameters<typeof locallyPricedUsage>[1])
      : extractUsageWithCost(response)
  }

  function embeddingUsageFor(modelString: string, response: EmbedResponse | EmbedManyResponse): UsageWithCost {
    return isLocallyPriced(parseModelId(modelString).provider)
      ? locallyPricedUsage(modelString, { usage: { inputTokens: response.usage.tokens, outputTokens: 0 } })
      : extractUsageWithCost(response)
  }

  const defaultRepair = config.defaults?.repair ?? stripMarkdownFences

  function getLanguageModel(ref: string): LanguageModel {
    const modelString = resolveRoute(ref)
    const { provider, modelId } = parseModelId(modelString)

    switch (provider) {
      case "openrouter":
        if (!providers.openrouter) {
          throw new Error("OpenRouter not configured. Set OPENROUTER_API_KEY or provide openrouter.apiKey in config.")
        }
        logger.debug({ provider, modelId }, "Creating language model instance")
        if (modelString === LUNA) return providers.luna!.responses(modelId)
        return providers.openrouter.chat(modelId, { usage: { include: true } })
      case "anthropic":
        if (!providers.anthropic) {
          throw new Error("Anthropic not configured. Set ANTHROPIC_API_KEY or provide anthropic.apiKey in config.")
        }
        localPrice(provider, modelId)
        logger.debug({ provider, modelId }, "Creating language model instance")
        return providers.anthropic(modelId)
      case "subq":
        if (!providers.subq) {
          throw new Error("SubQ not configured. Set SUBQ_API_KEY or provide subq.apiKey in config.")
        }
        localPrice(provider, modelId)
        logger.debug({ provider, modelId }, "Creating language model instance")
        return providers.subq.chat(modelId)
      case "openai":
        if (!providers.openai) {
          throw new Error("OpenAI not configured. Set OPENAI_API_KEY or provide openai.apiKey in config.")
        }
        localPrice(provider, modelId)
        logger.debug({ provider, modelId }, "Creating language model instance")
        return providers.openai.chat(modelId)
      default:
        throw new Error(`Unsupported provider: "${provider}". Currently supported: openrouter, anthropic, subq, openai`)
    }
  }

  function getEmbeddingModel(ref: string): EmbeddingModel {
    const { provider, modelId } = parseModelId(resolveRoute(ref))

    switch (provider) {
      case "openrouter":
        if (!providers.openrouter) {
          throw new Error("OpenRouter not configured. Set OPENROUTER_API_KEY or provide openrouter.apiKey in config.")
        }
        logger.debug({ provider, modelId }, "Creating embedding model instance")
        return providers.openrouter.textEmbeddingModel(modelId, { usage: { include: true } })
      case "openai":
        if (!providers.openai) {
          throw new Error("OpenAI not configured. Set OPENAI_API_KEY or provide openai.apiKey in config.")
        }
        localPrice(provider, modelId)
        logger.debug({ provider, modelId }, "Creating embedding model instance")
        return providers.openai.embedding(modelId)
      default:
        throw new Error(`Unsupported embedding provider: "${provider}". Currently supported: openrouter, openai`)
    }
  }

  async function admit(context: CostContext, functionId: string): Promise<void> {
    config.beforeCall?.(functionId)
    if (!config.spendGate) return
    const request = { workspaceId: context.workspaceId, userId: context.userId, functionId }
    const decision = await config.spendGate.admit(request)
    if (decision.allowed) return
    logger.warn({ ...request, reason: decision.reason }, "AI call denied by spend limit")
    throw new AISpendDeniedError(request, decision.reason)
  }

  function buildTelemetry(telemetry: TelemetryConfig) {
    return {
      isEnabled: true,
      functionId: telemetry.functionId,
    } as const
  }

  function maybeDisclose(params: {
    context: CostContext
    functionId: string
    modelString?: string
    metadata?: Record<string, unknown>
  }): void {
    if (!config.accessLogSink) return
    try {
      let provider = "unknown"
      let modelId = "unknown"
      if (params.modelString) {
        try {
          const parsed = parseModelId(params.modelString)
          provider = parsed.provider
          modelId = parsed.modelId
        } catch {}
      }
      const result = config.accessLogSink.record({
        functionId: params.functionId,
        provider,
        modelId,
        context: params.context,
        metadata: params.metadata,
      })
      if (result && typeof (result as Promise<void>).catch === "function") {
        void (result as Promise<void>).catch((error) => {
          logger.error({ error, functionId: params.functionId }, "Failed to record AI access-log disclose")
        })
      }
    } catch (error) {
      logger.error({ error, functionId: params.functionId }, "Failed to record AI access-log disclose")
    }
  }

  async function maybeRecordUsage(params: {
    context: CostContext
    functionId: string
    modelString: string
    usage: UsageWithCost
    latencyMs?: number
    metadata?: Record<string, unknown>
  }): Promise<void> {
    if (!config.costRecorder) return

    const parsed = parseModelId(params.modelString)

    try {
      await config.costRecorder.recordUsage({
        workspaceId: params.context.workspaceId,
        userId: params.context.userId,
        sessionId: params.context.sessionId,
        functionId: params.functionId,
        model: registry.modelIdOf(params.modelString) ?? `${parsed.modelProvider}/${parsed.modelName}`,
        provider: parsed.provider,
        origin: params.context.origin ?? "system",
        usage: params.usage,
        latencyMs: params.latencyMs,
        metadata: params.metadata,
      })
    } catch (error) {
      logger.error(
        { error, functionId: params.functionId, model: params.modelString },
        "Failed to record AI usage cost"
      )
    }
  }

  return {
    parseModel: (modelString) => parseModelId(resolveRoute(modelString)),
    getLanguageModel,
    getEmbeddingModel,
    canRunModel: (modelString) => routesFor(modelString).length > 0,
    routesFor,
    resolveRoute,

    async generateText(requested) {
      const options = { ...requested, model: resolveRoute(requested.model) }
      await admit(options.context, options.telemetry.functionId)
      const resolvedModel = getLanguageModel(options.model)
      const model =
        options.model === LUNA
          ? providers.openrouter!.chat("openai/gpt-6-luna", { usage: { include: true } })
          : resolvedModel
      maybeDisclose({
        context: options.context,
        functionId: options.telemetry.functionId,
        modelString: options.model,
        metadata: options.telemetry.metadata as Record<string, unknown> | undefined,
      })
      const startedAt = Date.now()
      const response = await aiGenerateText({
        model,
        messages: options.messages as ModelMessage[],
        allowSystemInMessages: true,
        maxOutputTokens: options.maxTokens,
        temperature: temperatureFor(options.model, options.temperature),
        abortSignal: options.abortSignal,
        ...(options.reasoningEffort
          ? { providerOptions: reasoningProviderOptions(options.model, options.reasoningEffort) }
          : {}),
        experimental_telemetry: buildTelemetry(options.telemetry),
      })

      const usage = usageFor(options.model, response)
      logger.debug({ usage, model: options.model }, "AI generateText completed with usage")

      await maybeRecordUsage({
        context: options.context,
        functionId: options.telemetry.functionId,
        modelString: options.model,
        usage,
        latencyMs: Date.now() - startedAt,
        metadata: options.telemetry.metadata as Record<string, unknown> | undefined,
      })

      return {
        value: response.text,
        response,
        usage,
      }
    },

    async generateTextWithTools(requested: GenerateTextWithToolsOptions): Promise<GenerateTextWithToolsResult> {
      const options = { ...requested, modelString: resolveRoute(requested.modelString) }
      if (
        typeof options.model !== "string" &&
        options.model.provider === "openai.responses" &&
        options.model.modelId === "openai/gpt-6-luna" &&
        options.modelString !== LUNA
      ) {
        throw new Error("GPT-6 Luna tool calls require the matching modelString for stateless Responses and exact cost")
      }
      await admit(options.context, options.telemetry.functionId)
      maybeDisclose({
        context: options.context,
        functionId: options.telemetry.functionId,
        modelString: options.modelString,
        metadata: options.telemetry.metadata as Record<string, unknown> | undefined,
      })
      const { system, messages } = options.cachePrefix
        ? applyCacheBreakpoints({
            system: options.system,
            volatileSystem: options.volatileSystem,
            messages: options.messages,
            modelString: options.modelString,
            breakpointAfter: options.cacheBreakpointAfter,
          })
        : {
            system: [options.system, options.volatileSystem].filter(Boolean).join("\n\n") || undefined,
            messages: options.messages,
          }

      const startedAt = Date.now()
      const response = await aiGenerateText({
        model: options.model,
        ...(options.modelString === LUNA ? { include: { responseBody: true } } : {}),
        system,
        messages,
        allowSystemInMessages: true,
        tools: options.tools,
        providerOptions: options.modelString === LUNA ? { openai: { store: false } } : undefined,
        maxOutputTokens: options.maxTokens,
        ...(options.modelString === LUNA
          ? {}
          : { temperature: temperatureFor(options.modelString, options.temperature) }),
        abortSignal: options.abortSignal,
        maxRetries: options.maxRetries,
        experimental_telemetry: buildTelemetry(options.telemetry),
      })

      const usage = options.modelString === LUNA ? lunaUsage(response) : usageFor(options.modelString, response)
      logger.debug(
        { usage, model: options.modelString, functionId: options.telemetry.functionId },
        "AI generateTextWithTools completed with usage"
      )

      await maybeRecordUsage({
        context: options.context,
        functionId: options.telemetry.functionId,
        modelString: options.modelString,
        usage,
        latencyMs: Date.now() - startedAt,
        metadata: options.telemetry.metadata as Record<string, unknown> | undefined,
      })

      return {
        text: response.text,
        toolCalls: response.toolCalls.map((tc) => ({
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          input: tc.input,
        })),
        response: { messages: response.response.messages },
        usage,
      }
    },

    async generateObject<T extends z.ZodType>(requested: GenerateObjectOptions<T>): Promise<ObjectResult<z.infer<T>>> {
      const options = { ...requested, model: resolveRoute(requested.model) }
      await admit(options.context, options.telemetry.functionId)
      const lunaChat = options.model === LUNA && options.reasoningEffort !== undefined
      const model = lunaChat
        ? providers.openrouter!.chat("openai/gpt-6-luna", { usage: { include: true } })
        : getLanguageModel(options.model)
      const repair = options.repair === false ? undefined : (options.repair ?? defaultRepair)

      maybeDisclose({
        context: options.context,
        functionId: options.telemetry.functionId,
        modelString: options.model,
        metadata: options.telemetry.metadata as Record<string, unknown> | undefined,
      })
      const startedAt = Date.now()
      // @ts-expect-error AI SDK generateObject has complex generics; we validate schema type at our interface level
      const response = await aiGenerateObject({
        model,
        ...(options.model === LUNA && !lunaChat ? { include: { responseBody: true } } : {}),
        schema: options.schema,
        messages: options.messages as ModelMessage[],
        allowSystemInMessages: true,
        maxOutputTokens: options.maxTokens,
        temperature: temperatureFor(options.model, options.temperature),
        abortSignal: options.abortSignal,
        providerOptions: generationProviderOptions(options.model, options.reasoningEffort),
        experimental_repairText: repair,
        experimental_telemetry: buildTelemetry(options.telemetry),
      })

      const usage = options.model === LUNA && !lunaChat ? lunaUsage(response) : usageFor(options.model, response)
      logger.debug({ usage, model: options.model }, "AI generateObject completed with usage")

      await maybeRecordUsage({
        context: options.context,
        functionId: options.telemetry.functionId,
        modelString: options.model,
        usage,
        latencyMs: Date.now() - startedAt,
        metadata: options.telemetry.metadata as Record<string, unknown> | undefined,
      })

      return {
        value: response.object as z.infer<T>,
        response: {
          usage: response.usage,
        },
        usage,
      }
    },

    async generateDecisions(requested: GenerateDecisionsOptions): Promise<DecisionsResult> {
      const options = { ...requested, model: resolveRoute(requested.model) }
      const functionId = options.telemetry.functionId
      await admit(options.context, functionId)

      const { provider, modelId } = parseModelId(options.model)
      let endpoint: string
      let apiKey: string
      switch (provider) {
        case "openrouter":
          if (!config.openrouter) {
            throw new Error("OpenRouter not configured. Set OPENROUTER_API_KEY or provide openrouter.apiKey in config.")
          }
          endpoint = DECISIONS_ENDPOINTS.openrouter
          apiKey = config.openrouter.apiKey
          break
        case "typesafe":
          if (!config.typesafe) {
            throw new Error("TypeSafe not configured. Set TYPESAFE_API_KEY or provide typesafe.apiKey in config.")
          }
          localPrice(provider, modelId)
          endpoint = DECISIONS_ENDPOINTS.typesafe
          apiKey = config.typesafe.apiKey
          break
        default:
          throw new Error(`Unsupported decisions provider: "${provider}". Currently supported: openrouter, typesafe`)
      }

      maybeDisclose({
        context: options.context,
        functionId,
        modelString: options.model,
        metadata: options.telemetry.metadata as Record<string, unknown> | undefined,
      })
      const startedAt = Date.now()
      const result = await requestDecisions({
        endpoint,
        apiKey,
        modelId,
        state: options.state,
        questions: options.questions,
        abortSignal: options.abortSignal,
      })
      const usage = isLocallyPriced(provider)
        ? locallyPricedUsage(options.model, {
            usage: { inputTokens: result.usage.promptTokens, outputTokens: result.usage.completionTokens },
          })
        : result.usage

      logger.debug({ usage, model: options.model }, "AI generateDecisions completed with usage")

      await maybeRecordUsage({
        context: options.context,
        functionId,
        modelString: options.model,
        usage,
        latencyMs: Date.now() - startedAt,
        metadata: options.telemetry.metadata as Record<string, unknown> | undefined,
      })

      return { answers: result.answers, usage }
    },

    async embed(requested) {
      const options = { ...requested, model: resolveRoute(requested.model) }
      await admit(options.context, options.telemetry.functionId)
      const model = getEmbeddingModel(options.model)
      maybeDisclose({
        context: options.context,
        functionId: options.telemetry.functionId,
        modelString: options.model,
        metadata: options.telemetry.metadata as Record<string, unknown> | undefined,
      })
      const startedAt = Date.now()
      const response = await aiEmbed({
        model,
        value: options.value,
        abortSignal: options.abortSignal,
        experimental_telemetry: buildTelemetry(options.telemetry),
      })

      const usage = embeddingUsageFor(options.model, response)
      logger.debug({ usage, model: options.model }, "AI embed completed with usage")

      await maybeRecordUsage({
        context: options.context,
        functionId: options.telemetry.functionId,
        modelString: options.model,
        usage,
        latencyMs: Date.now() - startedAt,
        metadata: options.telemetry.metadata as Record<string, unknown> | undefined,
      })

      return {
        value: response.embedding,
        response,
        usage,
      }
    },

    async embedMany(requested) {
      const options = { ...requested, model: resolveRoute(requested.model) }
      await admit(options.context, options.telemetry.functionId)
      const model = getEmbeddingModel(options.model)
      const embedManyMetadata = { ...options.telemetry.metadata, count: options.values.length } as Record<
        string,
        unknown
      >
      maybeDisclose({
        context: options.context,
        functionId: options.telemetry.functionId,
        modelString: options.model,
        metadata: embedManyMetadata,
      })
      const startedAt = Date.now()
      const response = await aiEmbedMany({
        model,
        values: options.values,
        abortSignal: options.abortSignal,
        experimental_telemetry: buildTelemetry(options.telemetry),
      })

      const usage = embeddingUsageFor(options.model, response)
      logger.debug({ usage, model: options.model, count: options.values.length }, "AI embedMany completed with usage")

      await maybeRecordUsage({
        context: options.context,
        functionId: options.telemetry.functionId,
        modelString: options.model,
        usage,
        latencyMs: Date.now() - startedAt,
        metadata: embedManyMetadata,
      })

      return {
        value: response.embeddings,
        response,
        usage,
      }
    },
  }
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const name = (err as { name?: unknown }).name
  if (typeof name !== "string") return false
  return name === "AbortError" || name === "TimeoutError"
}
