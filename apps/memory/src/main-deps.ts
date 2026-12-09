import type { Pool } from "pg"
import {
  acceptsTemperature,
  createAI,
  createModelRegistry,
  createStaticConfigResolver,
  DecisionsAvailability,
  isDecisionsModel,
  modelKind,
  parseModelId,
  type AI,
  type ComponentConfig,
  type ConfigResolver,
  type ModelKind,
} from "@threahq/agent-runtime"
import { assertNoHeldConnection, logger } from "@threahq/backend-common"
import {
  createBoundaryExtractor,
  createMemoService,
  DecisionsRelevanceScorer,
  EmbeddingService,
  LLMRelevanceScorer,
  MEMORY_COMPONENT_DEFAULTS,
  MEMORY_COMPONENT_PATHS,
  MemoService,
  PREPARED_RECALL_LLM_SCORER_TIMEOUT_MS,
  PREPARED_RECALL_QUESTION,
  Reranker,
  ResidencyRoutedRelevanceScorer,
  SearchQueryExpander,
  SearchRefiner,
  StubAcceptingRelevanceScorer,
  StubBoundaryExtractor,
  StubEmbeddingService,
  StubMemoClassifier,
  StubMemorizer,
  StubQueryExpander,
  StubRelevanceScorer,
  StubReranker,
  StubSearchRefiner,
  unpinnedResidency,
  type BoundaryExtractor,
  type EmbeddingServiceLike,
  type MemoServiceConfig,
  type QueryExpanderLike,
  type RelevanceQuestion,
  type RelevanceScorerLike,
  type RerankerLike,
  type SearchRefinerLike,
} from "@threahq/memory"
import { DailyBudgetGate, DailySpendRecorder } from "./ai-spend"
import { PROVIDER_KEY_ENV, type MemoryAIConfig, type ModelOverrides } from "./config"

export type MemoServiceBase = Omit<MemoServiceConfig, "classifier" | "memorizer">

type ProviderConfig = Extract<MemoryAIConfig, { useStubAI: false }>

/** Every part of the engine that calls a model, real or stubbed together. */
export interface MemoryAIParts {
  embeddingService: EmbeddingServiceLike
  reranker: RerankerLike
  recallScorer: RelevanceScorerLike
  messageScorer: RelevanceScorerLike
  queryExpander: QueryExpanderLike
  searchRefiner: SearchRefinerLike
  boundaryExtractor: BoundaryExtractor
  createMemoService: (base: MemoServiceBase) => MemoService
}

export function createStubAIParts(overrides: Partial<MemoryAIParts> = {}): MemoryAIParts {
  return {
    embeddingService: new StubEmbeddingService(),
    reranker: new StubReranker(),
    recallScorer: new StubAcceptingRelevanceScorer(),
    messageScorer: new StubRelevanceScorer(),
    queryExpander: new StubQueryExpander(),
    searchRefiner: new StubSearchRefiner(),
    boundaryExtractor: new StubBoundaryExtractor(),
    createMemoService: (base) =>
      new MemoService({ ...base, classifier: new StubMemoClassifier(), memorizer: new StubMemorizer() }),
    ...overrides,
  }
}

/**
 * The one place provider credentials become a model client. Every workspace shares it today; a per-workspace key
 * would be resolved here.
 */
function createProviderAI(config: ProviderConfig, pool: Pool): AI {
  if (config.dailyBudgetMicroUsd === null) {
    logger.info("No AI spend cap: MEMORY_AI_DAILY_BUDGET_USD is unset")
  } else {
    logger.info({ dailyBudgetUsd: config.dailyBudgetMicroUsd / 1_000_000 }, "AI spend capped per workspace per UTC day")
  }
  const key = (apiKey: string | undefined) => (apiKey ? { apiKey } : undefined)
  return createAI({
    openrouter: key(config.openrouterApiKey),
    anthropic: key(config.anthropicApiKey),
    subq: key(config.subqApiKey),
    openai: key(config.openaiApiKey),
    typesafe: key(config.typesafeApiKey),
    costRecorder: new DailySpendRecorder(pool),
    spendGate:
      config.dailyBudgetMicroUsd === null
        ? undefined
        : new DailyBudgetGate({ pool, budgetMicroUsd: config.dailyBudgetMicroUsd }),
    beforeCall: (functionId) => assertNoHeldConnection(`ai:${functionId}`),
  })
}

type ComponentPath = (typeof MEMORY_COMPONENT_PATHS)[keyof typeof MEMORY_COMPONENT_PATHS]

/** A language model on the decisions path replaces the decision model everywhere it would run. */
function kindsFor(path: ComponentPath): readonly ModelKind[] {
  if (path === MEMORY_COMPONENT_PATHS.EMBEDDING) return ["embedding"]
  if (path === MEMORY_COMPONENT_PATHS.DECISIONS) return ["decisions", "language"]
  return ["language"]
}

/**
 * Resolves every component's model, failing boot when one is unknown, of the wrong kind for its path, on a provider
 * without a key, or handed a temperature it does not take.
 */
async function resolveRunnableModels(
  ai: AI,
  configResolver: ConfigResolver,
  overrides: ModelOverrides
): Promise<Record<ComponentPath, string>> {
  const registry = createModelRegistry()
  const models = {} as Record<ComponentPath, string>
  for (const path of Object.values(MEMORY_COMPONENT_PATHS)) {
    const { modelId } = await configResolver.resolve<ComponentConfig>(path)
    const override = overrides[path]
    if (override && "temperature" in override && override.temperature !== undefined && !acceptsTemperature(modelId)) {
      throw new Error(`MEMORY_MODEL_OVERRIDES: "${path}" sets a temperature, which ${modelId} does not take`)
    }
    const kind = modelKind(modelId, registry)
    if (!kind) {
      throw new Error(
        `MEMORY_MODEL_OVERRIDES: "${path}" names ${modelId}, which is neither in the model registry nor priced for a direct provider`
      )
    }
    const kinds = kindsFor(path)
    if (!kinds.includes(kind)) {
      throw new Error(
        `MEMORY_MODEL_OVERRIDES: "${path}" names ${modelId}, of kind ${kind}; this path takes kind ${kinds.join(" or ")}`
      )
    }
    if (!ai.canRunModel(modelId)) {
      throw new Error(`"${path}" runs ${modelId}, which needs ${PROVIDER_KEY_ENV[parseModelId(modelId).provider]}`)
    }
    models[path] = modelId
  }
  return models
}

export async function createAIParts(config: MemoryAIConfig, pool: Pool): Promise<MemoryAIParts> {
  if (config.useStubAI) {
    logger.warn("Using stub AI services - NOT FOR PRODUCTION")
    return createStubAIParts()
  }
  const ai = createProviderAI(config, pool)
  const configResolver = createStaticConfigResolver({
    defaults: MEMORY_COMPONENT_DEFAULTS,
    overrides: config.modelOverrides,
  })
  const models = await resolveRunnableModels(ai, configResolver, config.modelOverrides)
  const decisionsPathModel = models[MEMORY_COMPONENT_PATHS.DECISIONS]
  const decisionsModel = isDecisionsModel(decisionsPathModel) ? decisionsPathModel : null
  const decisionsAvailability = new DecisionsAvailability()
  const relevanceScorer = (
    judged: { subject: string; question?: RelevanceQuestion; functionId: string },
    languageTimeoutMs?: number
  ): RelevanceScorerLike =>
    decisionsModel === null
      ? new LLMRelevanceScorer({ ai, ...judged, model: decisionsPathModel, timeoutMs: languageTimeoutMs })
      : new ResidencyRoutedRelevanceScorer({
          residency: unpinnedResidency,
          decisions: new DecisionsRelevanceScorer({ ai, ...judged, model: decisionsModel }),
          availability: decisionsAvailability,
        })
  return {
    embeddingService: new EmbeddingService({ ai, model: models[MEMORY_COMPONENT_PATHS.EMBEDDING] }),
    reranker: new Reranker({
      ai,
      subject: "knowledge memos",
      functionId: "memo-rerank",
      model: models[MEMORY_COMPONENT_PATHS.MEMO_RERANKER],
    }),
    recallScorer: relevanceScorer(
      { subject: "knowledge memos", question: PREPARED_RECALL_QUESTION, functionId: "prepared-recall-score" },
      PREPARED_RECALL_LLM_SCORER_TIMEOUT_MS
    ),
    messageScorer: relevanceScorer({ subject: "chat messages", functionId: "search-score" }),
    queryExpander: new SearchQueryExpander({ ai, model: models[MEMORY_COMPONENT_PATHS.SEARCH_EXPANSION] }),
    searchRefiner: new SearchRefiner({ ai, model: models[MEMORY_COMPONENT_PATHS.SEARCH_REFINE] }),
    boundaryExtractor: createBoundaryExtractor({
      ai,
      configResolver,
      aiResidency: unpinnedResidency,
      decisionsAvailability,
      decisionsModel,
    }),
    createMemoService: (base) =>
      createMemoService({ ...base, ai, configResolver, decisionsAvailability, decisionsModel }),
  }
}
