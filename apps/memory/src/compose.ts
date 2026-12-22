import type { Express } from "express"
import type { Pool } from "pg"
import {
  BackfillQueues,
  CleanupWorker,
  createBackfillChunkWorker,
  createBackfillPlanWorker,
  DisabledAnalyticsReporter,
  OutboxDispatcher,
  OutboxRetentionWorker,
  QueueFairness,
  QueueManager,
  QueueRepository,
  QueueRetentionWorker,
  QueueTiers,
  runMigrations,
  ScheduleManager,
  withSystemScope,
  TokenPoolRepository,
  type AnalyticsReporter,
  type BackfillChunkJobData,
  type BackfillPlanJobData,
} from "@threahq/backend-common"
import {
  BoundaryExtractionHandler,
  BoundaryExtractionService,
  ConversationEmbeddingHandler,
  createBoundaryExtractionWorker,
  createConversationEmbeddingWorker,
  createMemoBatchCheckWorker,
  createMemoBatchProcessWorker,
  createMessageEmbeddingWorker,
  createStalenessSweepWorker,
  deferWaitingPlacement,
  MemoAccumulatorHandler,
  MemoExplorerService,
  memoryCronSchedules,
  MemoryJobQueues,
  MessageEmbeddingHandler,
  MessageFormatter,
  PreparedRecall,
  registerMemoryBackfills,
  SearchService,
  type MemoryJobDataMap,
} from "@threahq/memory"
import { deferSpendDeniedToNextUtcDay } from "./ai-spend"
import { createApp } from "./app"
import { KeyService } from "./auth/key-service"
import { ChannelService } from "./channels/service"
import type { ConnectConfig } from "./config"
import { ConnectService } from "./connect/service"
import { MEMORY_SERVICE_MIGRATION_DIRS } from "./db/migrations"
import { assertSystemScopeSeesEveryRow, assertWorkspaceScopeCanQuery } from "./db/pools"
import { createDrain } from "./drain"
import { memoryServiceHost } from "./host"
import { IngestService } from "./ingest/service"
import type { MemoryAIParts } from "./main-deps"
import { MemoQueryService } from "./query/service"

export type MemoryServiceJobDataMap = MemoryJobDataMap & {
  [BackfillQueues.PLAN]: BackfillPlanJobData
  [BackfillQueues.CHUNK]: BackfillChunkJobData
}

const PIPELINE_QUEUES = [
  MemoryJobQueues.BOUNDARY_EXTRACT,
  MemoryJobQueues.CONVERSATION_EMBEDDING_GENERATE,
  MemoryJobQueues.MESSAGE_EMBEDDING_GENERATE,
  MemoryJobQueues.MEMO_BATCH_PROCESS,
  BackfillQueues.PLAN,
  BackfillQueues.CHUNK,
]

export interface ComposeMemoryDeps {
  pool: Pool
  listenPool: Pool
  migrationPool: Pool
  ai: MemoryAIParts
  analyticsReporter?: AnalyticsReporter
  connect?: ConnectConfig | null
  now?: () => Date
  queryRateLimitMax?: number
}

export interface ComposedMemory {
  app: Express
  start: () => Promise<void>
  stop: () => Promise<void>
  drain: (options?: { timeoutMs?: number }) => Promise<void>
}

export function composeMemory(deps: ComposeMemoryDeps): ComposedMemory {
  const { pool, listenPool, migrationPool, ai } = deps
  const host = memoryServiceHost
  const analyticsReporter = deps.analyticsReporter ?? new DisabledAnalyticsReporter()

  const keys = new KeyService({ pool })
  const ingestService = new IngestService({ pool })
  const memoExplorerService = new MemoExplorerService({
    pool,
    embeddingService: ai.embeddingService,
    reranker: ai.reranker,
    host,
  })
  const preparedRecall = new PreparedRecall({ memoExplorerService, scorer: ai.recallScorer, analyticsReporter })
  const searchService = new SearchService({
    pool,
    embeddingService: ai.embeddingService,
    queryExpander: ai.queryExpander,
    relevanceScorer: ai.messageScorer,
    memoSearch: memoExplorerService,
    refiner: ai.searchRefiner,
    streams: host.streams,
  })
  const memoQueryService = new MemoQueryService({ pool, host, memoExplorerService, preparedRecall, searchService })
  const connectService = deps.connect
    ? new ConnectService({ pool, keys, config: deps.connect, now: deps.now ?? (() => new Date()) })
    : null
  const memoService = ai.createMemoService({
    pool,
    embeddingService: ai.embeddingService,
    messageFormatter: new MessageFormatter(host.actors),
    host,
    analyticsReporter,
    now: deps.now,
  })

  const jobQueue = new QueueManager<MemoryServiceJobDataMap>({
    pool,
    queueRepository: QueueRepository,
    tokenPoolRepository: TokenPoolRepository,
    pollIntervalMs: 500,
    refillDebounceMs: 100,
    processingConcurrency: 3,
    deferFor: (error) => deferWaitingPlacement(error) ?? deferSpendDeniedToNextUtcDay(error),
    tiers: { [QueueTiers.LIGHT]: { maxActiveTokens: 4 }, [QueueTiers.HEAVY]: { maxActiveTokens: 2 } },
  })
  const light = { tier: QueueTiers.LIGHT, fairness: QueueFairness.NONE }
  const memoBatchCheck = createMemoBatchCheckWorker({ pool, memoService, jobQueue })
  jobQueue.registerHandler(
    MemoryJobQueues.BOUNDARY_EXTRACT,
    createBoundaryExtractionWorker({ pool, service: new BoundaryExtractionService(pool, ai.boundaryExtractor, host) }),
    light
  )
  jobQueue.registerHandler(MemoryJobQueues.CONVERSATION_STALENESS_SWEEP, createStalenessSweepWorker({ pool }), light)
  jobQueue.registerHandler(
    MemoryJobQueues.CONVERSATION_EMBEDDING_GENERATE,
    createConversationEmbeddingWorker({ pool, embeddingService: ai.embeddingService, streams: host.streams }),
    light
  )
  jobQueue.registerHandler(
    MemoryJobQueues.MESSAGE_EMBEDDING_GENERATE,
    createMessageEmbeddingWorker({ pool, embeddingService: ai.embeddingService, streams: host.streams }),
    light
  )
  jobQueue.registerHandler(MemoryJobQueues.MEMO_BATCH_CHECK, memoBatchCheck, light)
  jobQueue.registerHandler(
    MemoryJobQueues.MEMO_BATCH_PROCESS,
    createMemoBatchProcessWorker({ pool, memoService, jobQueue }),
    { tier: QueueTiers.HEAVY, fairness: QueueFairness.WORKSPACE }
  )
  jobQueue.registerHandler(
    BackfillQueues.PLAN,
    createBackfillPlanWorker({ pool, chunkQueueName: BackfillQueues.CHUNK }),
    light
  )
  jobQueue.registerHandler(BackfillQueues.CHUNK, createBackfillChunkWorker({ pool }), light)

  const outboxHandlers = [
    new BoundaryExtractionHandler(pool, jobQueue, host.streams),
    new MemoAccumulatorHandler(pool, host.streams),
    new ConversationEmbeddingHandler(pool, jobQueue, host.streams),
    new MessageEmbeddingHandler(pool, jobQueue, host.streams),
  ]
  const listenerIds = outboxHandlers.map((handler) => handler.listenerId)
  const outboxDispatcher = new OutboxDispatcher({ listenPool, outboxPool: pool, fallbackPollMs: 2000 })
  const scheduleManager = new ScheduleManager(pool, { lookaheadSeconds: 60, intervalMs: 10000, batchSize: 100 })
  const cleanupWorker = new CleanupWorker(pool, { intervalMs: 300000, expiredThresholdMs: 300000 })
  const outboxRetentionWorker = new OutboxRetentionWorker(pool, { listenerIds })
  const queueRetentionWorker = new QueueRetentionWorker(pool)

  const start = async () => {
    await runMigrations(migrationPool, MEMORY_SERVICE_MIGRATION_DIRS)
    await assertSystemScopeSeesEveryRow(pool)
    await assertWorkspaceScopeCanQuery(pool)
    registerMemoryBackfills({ embeddingService: ai.embeddingService, streams: host.streams })
    for (const handler of outboxHandlers) {
      await handler.ensureListener()
      outboxDispatcher.register(handler)
    }
    await jobQueue.start()
    for (const { queue, intervalSeconds } of memoryCronSchedules) {
      await jobQueue.schedule(queue, intervalSeconds, { workspaceId: "system" }, null)
    }
    scheduleManager.start()
    cleanupWorker.start()
    await outboxDispatcher.start()
    outboxRetentionWorker.start()
    queueRetentionWorker.start()
  }

  const stop = async () => {
    await queueRetentionWorker.stop()
    await outboxRetentionWorker.stop()
    await outboxDispatcher.stop()
    await Promise.all(outboxHandlers.map((handler) => handler.stop()))
    await cleanupWorker.stop()
    await scheduleManager.stop()
    await jobQueue.stop()
  }

  const drain = createDrain({ pool, listenerIds, queueNames: PIPELINE_QUEUES, memoService })

  return {
    app: createApp({
      pool,
      keys,
      ingestService,
      memoQueryService,
      channelService: new ChannelService({ pool, host }),
      connectService,
      analyticsReporter,
      queryRateLimitMax: deps.queryRateLimitMax,
    }),
    start: () => withSystemScope(start),
    stop: () => withSystemScope(stop),
    drain: (options) => withSystemScope(() => drain(options)),
  }
}
