import type { Pool } from "pg"
import {
  createAI,
  createModelRegistry,
  createStaticConfigResolver,
  DecisionsAvailability,
  type AI,
  type ComponentConfig,
  type ConfigResolver,
} from "@threahq/agent-runtime"
import { logger } from "@threahq/backend-common"
import {
  createBoundaryExtractor,
  createMemoService,
  DecisionsRelevanceScorer,
  EmbeddingService,
  MEMORY_COMPONENT_DEFAULTS,
  MEMORY_COMPONENT_PATHS,
  MemoService,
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
  type RelevanceScorerLike,
  type RerankerLike,
  type SearchRefinerLike,
} from "@threahq/memory"
import { DailyBudgetGate, DailySpendRecorder } from "./ai-spend"
import type { MemoryAIConfig } from "./config"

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
  return createAI({
    openrouter: { apiKey: config.openrouterApiKey },
    anthropic: config.anthropicApiKey ? { apiKey: config.anthropicApiKey } : undefined,
    subq: config.subqApiKey ? { apiKey: config.subqApiKey } : undefined,
    costRecorder: new DailySpendRecorder(pool),
    spendGate:
      config.dailyBudgetMicroUsd === null
        ? undefined
        : new DailyBudgetGate({ pool, budgetMicroUsd: config.dailyBudgetMicroUsd }),
  })
}

/**
 * Fails boot when a component would run a model outside the registry, of the wrong kind (the embedding path needs an
 * embedding model, every other path a non-embedding one), or on a provider without a key.
 */
async function assertComponentModelsRunnable(ai: AI, configResolver: ConfigResolver): Promise<void> {
  const registry = createModelRegistry()
  for (const path of Object.values(MEMORY_COMPONENT_PATHS)) {
    const { modelId } = await configResolver.resolve<ComponentConfig>(path)
    if (!registry.getCapabilities(modelId)) {
      throw new Error(`MEMORY_MODEL_OVERRIDES: "${path}" names ${modelId}, which is not in the model registry`)
    }
    const embeds = registry.supportsOutputModality(modelId, "embedding")
    if (path === MEMORY_COMPONENT_PATHS.EMBEDDING && !embeds) {
      throw new Error(`MEMORY_MODEL_OVERRIDES: "${path}" names ${modelId}, which is not an embedding model`)
    }
    if (path !== MEMORY_COMPONENT_PATHS.EMBEDDING && embeds) {
      throw new Error(`MEMORY_MODEL_OVERRIDES: "${path}" names ${modelId}, an embedding model`)
    }
    if (!ai.canRunModel(modelId)) {
      throw new Error(`MEMORY_MODEL_OVERRIDES: "${path}" names ${modelId}, whose provider has no API key configured`)
    }
  }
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
  await assertComponentModelsRunnable(ai, configResolver)
  const decisionsAvailability = new DecisionsAvailability()
  const embeddingConfig = await configResolver.resolve<ComponentConfig>(MEMORY_COMPONENT_PATHS.EMBEDDING)
  return {
    embeddingService: new EmbeddingService({ ai, model: embeddingConfig.modelId }),
    reranker: new Reranker({ ai, subject: "knowledge memos", functionId: "memo-rerank" }),
    recallScorer: new ResidencyRoutedRelevanceScorer({
      residency: unpinnedResidency,
      decisions: new DecisionsRelevanceScorer({
        ai,
        subject: "knowledge memos",
        question: PREPARED_RECALL_QUESTION,
        functionId: "prepared-recall-score",
      }),
      availability: decisionsAvailability,
    }),
    messageScorer: new ResidencyRoutedRelevanceScorer({
      residency: unpinnedResidency,
      decisions: new DecisionsRelevanceScorer({ ai, subject: "chat messages", functionId: "search-score" }),
      availability: decisionsAvailability,
    }),
    queryExpander: new SearchQueryExpander({ ai }),
    searchRefiner: new SearchRefiner({ ai }),
    boundaryExtractor: createBoundaryExtractor({
      ai,
      configResolver,
      aiResidency: unpinnedResidency,
      decisionsAvailability,
    }),
    createMemoService: (base) => createMemoService({ ...base, ai, configResolver, decisionsAvailability }),
  }
}
