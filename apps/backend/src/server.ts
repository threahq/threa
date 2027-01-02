import { createServer, Server } from "http"
import { Server as SocketIOServer } from "socket.io"
import { createAdapter } from "@socket.io/postgres-adapter"
import { createApp, MAX_INBOUND_PAYLOAD_BYTES } from "./app"
import { DelegationService, createDelegationExpirySweep, validateDelegationContextRefs } from "./features/delegations"
import { DecisionService, createDecisionExpirySweep } from "./features/decisions"
import { SubagentService, createSubagentExpirySweep, startSubagent, resolveSubagentModels } from "./features/subagents"
import { SubagentFailureReasons, AgentSessionStatuses } from "@threahq/types"
import { registerRoutes } from "./routes"
import { registerThreaBackfills } from "./backfills"
import { registerSocketHandlers } from "./socket"
import { createDatabasePools, warmPool, type DatabasePools } from "./db"
import { runMigrations } from "./db/migrations"
import {
  WorkosAuthService,
  StubAuthService,
  WorkosApiKeyService,
  StubApiKeyService,
  SessionCookies,
  PostHogAnalyticsReporter,
  DisabledAnalyticsReporter,
  attachPostHogLogShipping,
  assertNoHeldConnection,
  QueryCounter,
  type AnalyticsReporter,
  type OnDLQHook,
  QueueManager,
  QueueTiers,
  QueueFairness,
  ScheduleManager,
  CleanupWorker,
  QueueRetentionWorker,
  QueueDepthSampler,
  QueueRepository,
  TokenPoolRepository,
  createBackfillPlanWorker,
  createBackfillChunkWorker,
} from "@threahq/backend-common"
import { BotChannelService } from "./features/api-keys"
import { UserApiKeyService as UserApiKeyServiceImpl } from "./features/user-api-keys"
import {
  VoiceTranscriptionService,
  createTranscription,
  createVoiceSessionSweeper,
  registerVoiceGateway,
  createPolishTranscript,
  createDecideVoiceBoundaryScope,
} from "./features/voice-transcription"
import {
  CallService,
  CloudflareRealtimeApi,
  CloudflareTurnIssuer,
  createCallSweeper,
  registerCallGateway,
  type RealtimeMediaApi,
} from "./features/calls"
import {
  BotApiKeyService,
  IdempotencyService,
  createBotRuntimeWriteOps,
  createIdempotencySweepWorker,
} from "./features/public-api"
import { IncomingWebhookService } from "./features/incoming-webhooks"
import {
  EnclaveRuntimesService,
  EnclaveClaimService,
  EnclaveClaimNudge,
  EnclaveDispatchHandler,
} from "./features/enclave-runtimes"
import {
  LinkPreviewService,
  LinkFaviconService,
  createLinkFaviconEnsureWorker,
  LinkPreviewOutboxHandler,
  createLinkPreviewWorker,
  createLinkPreviewVisibleRefreshWorker,
} from "./features/link-previews"
import { createGithubWebhookWorker, createGithubPreviewRefreshWorker } from "./features/github-webhooks"
import { GiphyService } from "./features/giphy"
import { WorkspaceIntegrationService, GithubRouteSyncHandler } from "./features/workspace-integrations"
import { WorkspaceAuthzService, findWorkspaceMemberById } from "./features/workspace-authz"
import {
  WorkspaceService,
  AvatarService,
  AvatarProcessingService,
  createAvatarProcessWorker,
  createAvatarProcessOnDLQ,
  UserRepository,
  WorkspaceIdentitySyncHandler,
} from "./features/workspaces"
import { InvitationService, InvitationShadowSyncHandler } from "./features/invitations"
import { WorkosOrgServiceImpl, StubWorkosOrgService } from "@threahq/backend-common"
import {
  PartitionMaintenanceWorker,
  SYSTEM_JOB_WORKSPACE_ID,
  withSystemScope,
  withWorkspaceScope,
} from "@threahq/backend-common"
import { loadGuideArticles } from "@threahq/user-guide"
import { AccessLogService, createAiAccessLogSink, DEFAULT_SUBSCRIBE_COALESCE_MS } from "./features/access-log"
import { StreamService, StreamBriefService } from "./features/streams"
import { EventService } from "./features/messaging"
import {
  DynamicNamingConversationTarget,
  DynamicNamingDocTarget,
  DynamicNamingEvaluator,
  DynamicNamingOutboxHandler,
  DynamicNamingService,
  DynamicNamingStreamTarget,
  QueueDynamicNamingScheduler,
  StubDynamicNamingEvaluator,
  createDynamicNamingWorker,
  type DynamicNamingTargetAdapter,
  type DynamicNamingTargetKind,
} from "./features/dynamic-naming"
import {
  DocActivityOutboxHandler,
  DocActivityService,
  DocMentionOutboxHandler,
  DocMentionService,
  DocAgentService,
  DocService,
  createDocActivityWorker,
  createDocMentionWorker,
} from "./features/docs"
import { AttachmentService, createAttachmentUploadSweepWorker } from "./features/attachments"
import { SearchQueryLogService } from "./features/search"
import { createThreaMemoryHost } from "./features/memos"
import {
  BoundaryExtractionService,
  BoundaryExtractionHandler,
  createBoundaryExtractionWorker,
  deferWaitingPlacement,
  createStalenessSweepWorker,
  createBoundaryExtractor,
  StubBoundaryExtractor,
  ConversationEmbeddingHandler,
  createConversationEmbeddingWorker,
  MessageEmbeddingHandler,
  createMessageEmbeddingWorker,
  EmbeddingService,
  MessageFormatter,
  createConversationAssigner,
  createMemoService,
  MemoExplorerService,
  Reranker,
  StubReranker,
  StubRelevanceScorer,
  ResidencyRoutedRelevanceScorer,
  DecisionsRelevanceScorer,
  StubMemoService,
  StubEmbeddingService,
  MemoAccumulatorHandler,
  createMemoBatchCheckWorker,
  createMemoBatchProcessWorker,
  PreparedRecall,
  PREPARED_RECALL_QUESTION,
  memoryCronSchedules,
  SearchService,
  SearchQueryExpander,
  StubQueryExpander,
  SearchRefiner,
  StubSearchRefiner,
} from "@threahq/memory"
import { ConversationService } from "./features/conversations"
import { UserPreferencesService } from "./features/user-preferences"
import { WorkspaceSettingsService } from "./features/workspace-settings"
import {
  DockerSandboxRunner,
  RailwaySandboxRunner,
  SandboxService,
  SandboxSessionTokenService,
  type SandboxRunner,
} from "./features/sandboxes"
import { FeatureFlagService } from "./features/feature-flags"
import { PlatformAdminService } from "./features/platform-admin"
import { SidebarConfigService } from "./features/sidebar-config"
import { UserE2eKeysService } from "./features/user-e2e-keys"
import { createS3Client, createS3Storage } from "./lib/storage/s3-client"
import { OutboxDispatcher, BroadcastHandler, OutboxRetentionWorker, type OutboxHandler } from "./lib/outbox"
import {
  CompanionHandler,
  MentionInvokeHandler,
  AgentMessageMutationHandler,
  ContextBagPrecomputeHandler,
  createContextBagPrecomputeWorker,
  createOrphanSessionCleanup,
  createPersonaAgentWorker,
  AgentFollowUpService,
  AgentFollowUpRepository,
  PersonaConfigService,
  createAgentFollowUpFireWorker,
  SessionCompactionService,
  ModelCompactionSummarizer,
  createSessionCompactWorker,
  ReflectiveCaptureService,
  createReflectiveCaptureWorker,
  WorkspaceAgent,
  PeopleResolver,
  StubPeopleResolver,
  GeneralResearcher,
  PersonaAgent,
  InjectionScreen,
  WebSearchJudge,
  TraceEmitter,
  SessionAbortRegistry,
  AgentSessionRepository,
  AgentSessionMetricsCollector,
  SESSION_COMPACTION_BUDGET_CHARS,
  buildAgentMessageContent,
  loadModelOffer,
  modelEntitlementsLoader,
} from "./features/agents"
import {
  EmojiImportService,
  EmojiUsageHandler,
  createEmojiImportReadOnDLQ,
  createEmojiImportReadWorker,
  createEmojiImportStageOnDLQ,
  createEmojiImportStageWorker,
  createEmojiImportSweepWorker,
} from "./features/emoji"
import { AnalyticsCostRecorder, AnalyticsOutboxHandler } from "./features/analytics"
import { SystemMessageService, SystemMessageOutboxHandler } from "./features/system-messages"
import { ActivityService, ActivityFeedHandler } from "./features/activity"
import { SyncService, SyncLogReconciliationWorker, SyncHeartbeatWorker, SyncLogRetentionWorker } from "./features/sync"
import { PerfCaptureRetentionWorker, PerfDiagnosticsService } from "./features/perf-diagnostics"
import {
  BotInvocationOutboxHandler,
  BotRuntimeInstanceRepository,
  BotRuntimeService,
  BotSocketRegistry,
  attachBotNamespace,
} from "./features/bot-runtimes"
import { SavedMessagesService, createSavedReminderWorker } from "./features/saved-messages"
import { SavedSuggestionsService } from "./features/saved-suggestions"
import { ScheduledMessagesService, createScheduledMessageSendWorker } from "./features/scheduled-messages"
import { DraftsService } from "./features/drafts"
import { OnboardingService } from "./features/onboarding"
import { LabelService, LabelAssignmentService, LabelMessageService } from "./features/labels"
import {
  BridgeClient,
  StreamConnectionExportService,
  StreamConnectionForwardService,
  StreamConnectionImportService,
  StreamConnectionPokeHandler,
  StreamConnectionProfileService,
  StreamConnectionService,
  StreamConnectionWriteService,
  createStreamConnectionSweepWorker,
  createStreamConnectionPullWorker,
  createStreamConnectionProfilesWorker,
  createStreamConnectionCopyAttachmentOnDLQ,
  createStreamConnectionCopyAttachmentWorker,
  StreamConnectionPullService,
  STREAM_CONNECTION_SWEEP_INTERVAL_SECONDS,
} from "./features/stream-connections"
import {
  PushService,
  PushNotificationHandler,
  CallRingPushHandler,
  PushTelemetry,
  createPushSessionCleanup,
  createPushDeliverWorker,
  createPushDeliverOnDLQ,
  createPushSessionExpiredWorker,
  isOutsideWorkingHours,
} from "./features/push"
import { AttachmentUploadedHandler, AttachmentEmbeddingHandler } from "./features/attachments"
import { AICostService, AISpendGate, WorkspaceAIResidencyPolicy, deferSpendDeniedJob } from "./features/ai-usage"
import {
  CommandRegistry,
  InviteCommand,
  RepliesCommand,
  ThreadCommand,
  createCommandWorker,
  CommandHandler,
} from "./features/commands"
import {
  createImageCaptionWorker,
  createImageThumbnailWorker,
  createPdfPrepareWorker,
  createPdfPageWorker,
  createPdfAssembleWorker,
  createTextProcessingWorker,
  createWordProcessingWorker,
  createExcelProcessingWorker,
  createVideoTranscodeSubmitWorker,
  createVideoTranscodeCheckWorker,
  createAttachmentEmbeddingWorker,
  ImageCaptionService,
  StubImageCaptionService,
  ImageThumbnailService,
  PdfProcessingService,
  StubPdfProcessingService,
  TextProcessingService,
  StubTextProcessingService,
  WordProcessingService,
  StubWordProcessingService,
  ExcelProcessingService,
  StubExcelProcessingService,
  VideoTranscodingService,
  StubVideoTranscodingService,
  ThreaMediaConvertClient,
  createAttachmentFailedOnDLQ,
  createVideoTranscodeOnDLQ,
  AudioProcessingService,
  StubAudioProcessingService,
  createAudioProcessWorker,
  createAudioProcessOnDLQ,
  resolveMediaTools,
  VideoStoryboardService,
  createVideoStoryboardWorker,
  createVideoStoryboardOnDLQ,
  createMalwareScanner,
} from "./features/attachments"
import { JobQueues, type AgentFollowUpFireJobData } from "./lib/queue"
import { AuthorTypes, resolveNotificationPause } from "@threahq/types"
import { serverInstanceId } from "./lib/id"
import { loadConfig } from "./lib/env"
import { createCorsOriginChecker } from "./lib/cors"
import type { AuthorType, ConversationDirective } from "@threahq/types"
import { logger } from "./lib/logger"
import {
  createAI,
  createBrowserbasePageBrowser,
  createGuardedReader,
  createModelRegistry,
  createWebSearchEngines,
  DecisionsAvailability,
  OpenRouterPriceCatalog,
} from "@threahq/agent-runtime"
import { createStaticConfigResolver } from "./lib/ai/static-config-resolver"
import type { JobDataMap, PersonaAgentJobData, ThreaQueueManager } from "./lib/queue"
import { UserSocketRegistry } from "./lib/user-socket-registry"
import { PoolMonitor, queueMetrics, queueDepthMetrics } from "./lib/observability"
import { ControlPlaneClient } from "./lib/control-plane-client"
import { E2eStreamsRepository } from "./features/e2e-streams"

export interface ServerInstance {
  server: Server
  io: SocketIOServer
  pools: DatabasePools
  jobQueue: ThreaQueueManager
  poolMonitor: PoolMonitor
  port: number
  fastShutdown: boolean
  analyticsReporter: AnalyticsReporter
  stop: () => Promise<void>
}

const MISSING_SCOPE_REPORT_INTERVAL_MS = 60_000

export async function startServer(): Promise<ServerInstance> {
  const config = loadConfig()
  const sessionCookies = new SessionCookies(config.sessionCookies)

  const { collectDefaultMetrics } = await import("./lib/observability")
  collectDefaultMetrics()
  logger.info("Prometheus metrics collection initialized")

  const analyticsReporter: AnalyticsReporter = config.posthog
    ? new PostHogAnalyticsReporter({ config: config.posthog, service: "backend", region: config.region })
    : new DisabledAnalyticsReporter()

  let missingScopeReportedAt = 0
  const pools = createDatabasePools(config.databaseUrl, {
    ...config.databasePools,
    enforceRls: config.databaseRls,
    onMissingScope: config.isProduction
      ? (err) => {
          logger.error({ err }, "Workspace database connection checked out without a database scope")
          if (Date.now() - missingScopeReportedAt < MISSING_SCOPE_REPORT_INTERVAL_MS) return
          missingScopeReportedAt = Date.now()
          analyticsReporter.captureEvent({
            distinctId: "service:missing_db_scope",
            event: "missing_db_scope",
            properties: { $process_person_profile: false },
          })
        }
      : undefined,
  })
  const pool = pools.main
  const queryCounter = config.isProduction ? undefined : new QueryCounter()
  queryCounter?.instrument(pool)

  const poolMonitor = new PoolMonitor(
    { main: pools.main, listen: pools.listen, realtime: pools.realtime },
    {
      logIntervalMs: 30000,
      warnThreshold: 80,
      disableLogging: true,
      trackCheckouts: !config.skipBackgroundMaintenance,
    }
  )
  if (!config.skipBackgroundMaintenance) withSystemScope(() => poolMonitor.start())

  await runMigrations(pools.owner)

  const { warmCount } = config.databasePools
  logger.info({ warmCount }, "Pre-warming connection pool...")
  try {
    await withSystemScope(() => warmPool(pools.main, warmCount))
    logger.info("Connection pool pre-warmed")
  } catch (err) {
    logger.warn({ err, warmCount }, "Connection pool pre-warm failed — continuing; pool will fill on demand")
  }

  const workosOrgService = config.useStubAuth ? new StubWorkosOrgService() : new WorkosOrgServiceImpl(config.workos)
  const s3Client = createS3Client(config.s3)
  const storage = createS3Storage(config.s3, s3Client)
  const avatarService = new AvatarService(storage)
  const streamService = new StreamService(pool)
  const featureFlagService = new FeatureFlagService(pool)
  const authService = config.useStubAuth ? new StubAuthService() : new WorkosAuthService(config.workos)

  const malwareScanner = createMalwareScanner(storage, config.attachments)
  const attachmentService = new AttachmentService(pool, storage, malwareScanner)
  await withSystemScope(() => attachmentService.recoverStalePendingScans())

  const costService = new AICostService({ pool })
  const accessLogService = new AccessLogService({ pool })
  const modelRegistry = createModelRegistry()
  const spendGate = new AISpendGate({ pool })

  const ai = createAI({
    openrouter: { apiKey: config.ai.openRouterApiKey },
    anthropic: config.ai.anthropicApiKey ? { apiKey: config.ai.anthropicApiKey } : undefined,
    subq: config.ai.subqApiKey ? { apiKey: config.ai.subqApiKey } : undefined,
    costRecorder: new AnalyticsCostRecorder(costService, analyticsReporter, modelRegistry),
    spendGate,
    beforeCall: (functionId) => assertNoHeldConnection(`ai:${functionId}`, analyticsReporter),
    accessLogSink: createAiAccessLogSink(accessLogService),
  })
  const configResolver = createStaticConfigResolver()
  const aiResidency = new WorkspaceAIResidencyPolicy({ pool })
  const savedMessagesService = new SavedMessagesService({ pool })
  const savedSuggestionsService = new SavedSuggestionsService({ pool, savedItemCreator: savedMessagesService })
  const memoryHost = createThreaMemoryHost({ residency: aiResidency })
  const eventService = new EventService(pool, createConversationAssigner(memoryHost))
  const messageFormatter = new MessageFormatter(memoryHost.actors)
  const conversationService = new ConversationService(pool)
  const userPreferencesService = new UserPreferencesService(pool)
  const perfDiagnosticsService = new PerfDiagnosticsService(
    pool,
    async (workspaceId, userId) =>
      (await userPreferencesService.getPreferences(workspaceId, userId)).performanceDiagnosticsOptIn
  )
  const workspaceSettingsService = new WorkspaceSettingsService(pool, modelRegistry)
  const platformAdminService = new PlatformAdminService(pool)
  const sidebarConfigService = new SidebarConfigService(pool)
  const userE2eKeysService = new UserE2eKeysService(pool)

  const decisionsAvailability = new DecisionsAvailability()
  const openRouterPriceCatalog = new OpenRouterPriceCatalog()
  if (!config.useStubAI) openRouterPriceCatalog.start()

  const embeddingService = config.useStubAI ? new StubEmbeddingService() : new EmbeddingService({ ai })
  const memoReranker = config.useStubAI
    ? new StubReranker()
    : new Reranker({ ai, subject: "knowledge memos", functionId: "memo-rerank" })
  const queryExpander = config.useStubAI ? new StubQueryExpander() : new SearchQueryExpander({ ai })
  const searchRefiner = config.useStubAI ? new StubSearchRefiner() : new SearchRefiner({ ai })
  const messageRelevanceScorer = config.useStubAI
    ? new StubRelevanceScorer()
    : new ResidencyRoutedRelevanceScorer({
        residency: aiResidency,
        decisions: new DecisionsRelevanceScorer({ ai, subject: "chat messages", functionId: "search-score" }),
        availability: decisionsAvailability,
      })
  const memoExplorerService = new MemoExplorerService({
    pool,
    embeddingService,
    reranker: memoReranker,
    host: memoryHost,
  })
  const preparedRecall = new PreparedRecall({
    memoExplorerService,
    analyticsReporter,
    scorer: config.useStubAI
      ? new StubRelevanceScorer()
      : new ResidencyRoutedRelevanceScorer({
          residency: aiResidency,
          decisions: new DecisionsRelevanceScorer({
            ai,
            subject: "knowledge memos",
            question: PREPARED_RECALL_QUESTION,
            functionId: "prepared-recall-score",
          }),
          availability: decisionsAvailability,
        }),
  })
  const searchService = new SearchService({
    pool,
    embeddingService,
    queryExpander,
    relevanceScorer: messageRelevanceScorer,
    memoSearch: memoExplorerService,
    refiner: searchRefiner,
    streams: memoryHost.streams,
  })
  const searchQueryLogService = new SearchQueryLogService(pool)

  const jobQueue = new QueueManager<JobDataMap>({
    pool,
    queueRepository: QueueRepository,
    tokenPoolRepository: TokenPoolRepository,
    metrics: queueMetrics,
    deferFor: (error) => deferWaitingPlacement(error) ?? deferSpendDeniedJob(error),
    pollIntervalMs: config.queue.pollIntervalMs,
    refillDebounceMs: 100,
    processingConcurrency: 3,
    tiers: {
      [QueueTiers.INTERACTIVE]: {
        maxActiveTokens: config.queue.interactiveTokens,
      },
      [QueueTiers.LIGHT]: {
        maxActiveTokens: config.queue.lightTokens,
      },
      [QueueTiers.HEAVY]: {
        maxActiveTokens: config.queue.heavyTokens,
      },
    },
  })
  const dynamicNamingScheduler = new QueueDynamicNamingScheduler(jobQueue)
  const dynamicNamingTarget = new DynamicNamingStreamTarget(pool, messageFormatter)
  const dynamicConversationNamingTarget = new DynamicNamingConversationTarget(pool, messageFormatter)
  const dynamicNamingEvaluator = config.useStubAI
    ? new StubDynamicNamingEvaluator()
    : new DynamicNamingEvaluator(ai, configResolver)
  const dynamicNamingService = new DynamicNamingService(
    pool,
    new Map<DynamicNamingTargetKind, DynamicNamingTargetAdapter>([
      ["stream", dynamicNamingTarget],
      ["conversation", dynamicConversationNamingTarget],
      ["doc", new DynamicNamingDocTarget(pool)],
    ]),
    dynamicNamingEvaluator,
    dynamicNamingScheduler
  )

  const workspaceService = new WorkspaceService(pool, avatarService, jobQueue, workosOrgService, {
    requireWorkspaceCreationInvite: config.workspaceCreationRequiresInvite,
  })
  const controlPlaneClient =
    config.controlPlaneUrl && config.internalApiKey
      ? new ControlPlaneClient(config.controlPlaneUrl, config.internalApiKey)
      : null
  const invitationService = new InvitationService(pool, workspaceService)
  const streamConnectionService = new StreamConnectionService({ pool, controlPlaneClient, featureFlagService })
  const streamConnectionExportService = new StreamConnectionExportService({ pool, featureFlagService, storage })
  const streamConnectionImportService = new StreamConnectionImportService({ pool, featureFlagService })
  const streamConnectionWriteService = new StreamConnectionWriteService({ pool, featureFlagService, eventService })
  const bridgeClient = config.bridge ? new BridgeClient(config.bridge) : null
  const streamConnectionPullService = bridgeClient
    ? new StreamConnectionPullService({ pool, bridgeClient, featureFlagService })
    : null
  const streamConnectionProfileService = bridgeClient
    ? new StreamConnectionProfileService({ pool, bridgeClient, featureFlagService, avatarService })
    : null
  const streamConnectionForwardService =
    bridgeClient && streamConnectionPullService
      ? new StreamConnectionForwardService({
          pool,
          bridgeClient,
          pullService: streamConnectionPullService,
          featureFlagService,
        })
      : null

  const scheduleManager = new ScheduleManager(pool, {
    lookaheadSeconds: 60,
    intervalMs: 10000,
    batchSize: 100,
  })

  const cleanupWorker = new CleanupWorker(pool, {
    intervalMs: 300000,
    expiredThresholdMs: 300000,
  })

  const agentSessionMetrics = new AgentSessionMetricsCollector(pool)

  const buildMessageParams = async (params: {
    workspaceId: string
    streamId: string
    authorId: string
    authorType: AuthorType
    content: string
    sources?: { title: string; url: string }[]
    sessionId?: string
    clientMessageId?: string
    accessibleStreamIds?: string[]
    conversation?: ConversationDirective
  }) => {
    const content = await buildAgentMessageContent({ pool, ...params })
    return {
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      authorId: params.authorId,
      authorType: params.authorType,
      ...content,
      sources: params.sources,
      sessionId: params.sessionId,
      clientMessageId: params.clientMessageId,
      accessibleStreamIds: params.accessibleStreamIds,
      conversation: params.conversation,
    }
  }
  const createMessage = async (params: Parameters<typeof buildMessageParams>[0] & { initiatingUserId: string }) =>
    eventService.createGeneratedMessage(
      { kind: "user", userId: params.initiatingUserId },
      await buildMessageParams(params)
    )
  const createInternalMessage = async (params: Parameters<typeof buildMessageParams>[0]) =>
    eventService.createMessage(await buildMessageParams(params))

  const editMessage = async (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    messageId: string
    actorId: string
    content: string
    accessibleStreamIds?: string[]
  }) => {
    const content = await buildAgentMessageContent({ pool, ...params })
    return eventService.editGeneratedMessage(
      { kind: "user", userId: params.initiatingUserId },
      {
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        messageId: params.messageId,
        ...content,
        actorId: params.actorId,
        actorType: "persona",
        accessibleStreamIds: params.accessibleStreamIds,
      }
    )
  }
  const deleteMessage = (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    messageId: string
    actorId: string
  }) =>
    eventService.deleteGeneratedMessage(
      { kind: "user", userId: params.initiatingUserId },
      {
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        messageId: params.messageId,
        actorId: params.actorId,
        actorType: "persona",
      }
    )
  const addReaction = (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    messageId: string
    emoji: string
    actorId: string
  }) =>
    eventService
      .addReactionForPrincipal(
        { kind: "user", userId: params.initiatingUserId },
        {
          workspaceId: params.workspaceId,
          streamId: params.streamId,
          messageId: params.messageId,
          emoji: params.emoji,
          userId: params.actorId,
          actorType: "persona",
        }
      )
      .then((result) => result?.message ?? null)
  const removeReaction = (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    messageId: string
    emoji: string
    actorId: string
  }) =>
    eventService
      .removeReactionForPrincipal(
        { kind: "user", userId: params.initiatingUserId },
        {
          workspaceId: params.workspaceId,
          streamId: params.streamId,
          messageId: params.messageId,
          emoji: params.emoji,
          userId: params.actorId,
          actorType: "persona",
        }
      )
      .then((result) => result?.message ?? null)
  const createThread = (
    params: Parameters<typeof streamService.createThreadInternal>[0] & { initiatingUserId: string }
  ) => {
    const { initiatingUserId, ...threadParams } = params
    return streamService.createThread({
      ...threadParams,
      principal: { kind: "user", userId: initiatingUserId },
    })
  }

  const activityService = new ActivityService({ pool })
  const syncService = new SyncService({ pool })
  const scheduledMessagesService = new ScheduledMessagesService({ pool, eventService })
  const agentFollowUpService = new AgentFollowUpService({ pool, workspaceSettingsService })
  const loadModelEntitlements = modelEntitlementsLoader({ workspaceSettingsService, featureFlagService })
  const modelPlacement = {
    modelRegistry,
    aiResidency,
    routesFor: (model: string) => ai.routesFor(model),
    loadModelEntitlements,
  }
  const loadWorkspaceModelOffer = (workspaceId: string) => loadModelOffer(modelPlacement, workspaceId)
  const personaConfigService = new PersonaConfigService({
    pool,
    streamService,
    attachmentService,
    loadGovernedModels: async (id: string) => {
      const [workspaceSettings, isOffered] = await Promise.all([
        workspaceSettingsService.getSettings(id),
        loadWorkspaceModelOffer(id),
      ])
      return resolveSubagentModels({ workspaceSettings, isOffered })
    },
    ...modelPlacement,
    priceCatalog: openRouterPriceCatalog,
  })
  const streamBriefService = new StreamBriefService({ pool })
  const docService = new DocService({ pool })
  const botChannelService = new BotChannelService({ pool })
  const docAgentService = new DocAgentService({ pool, docService, streamService, botChannelService })
  const delegationService = new DelegationService({ pool })
  const sessionAbortRegistry = new SessionAbortRegistry()
  const subagentService = new SubagentService({
    pool,
    streamService,
    stopThreadSession: async ({ workspaceId, threadStreamId }) => {
      const session = await AgentSessionRepository.findLatestByStream(pool, workspaceId, threadStreamId)
      if (
        !session ||
        (session.status !== AgentSessionStatuses.RUNNING && session.status !== AgentSessionStatuses.PENDING)
      ) {
        return false
      }
      return session.callbackTokenHash
        ? AgentSessionRepository.requestAbort(pool, workspaceId, session.id)
        : sessionAbortRegistry.abort(session.id, "user_abort")
    },
  })
  const subagentDelegationDeps = {
    subagentService,
    loadModelOffer: loadWorkspaceModelOffer,
    loadWorkspaceSettings: (id: string) => workspaceSettingsService.getSettings(id),
    loadUserPreferences: ({ workspaceId, userId }: { workspaceId: string; userId: string }) =>
      userPreferencesService.getPreferences(workspaceId, userId),
  }
  const draftsService = new DraftsService({ pool })
  const onboardingService = new OnboardingService({ pool, streamService })
  const labelService = new LabelService({ pool })
  const pushTelemetry = new PushTelemetry({ reporter: analyticsReporter })
  const pushService = new PushService({
    pool,
    telemetry: pushTelemetry,
    vapidConfig: config.push.enabled
      ? {
          publicKey: config.push.vapidPublicKey,
          privateKey: config.push.vapidPrivateKey,
          subject: config.push.vapidSubject,
        }
      : null,
    lookups: {
      isWorkspaceMember: async (workspaceId, userId) =>
        (await findWorkspaceMemberById(pool, workspaceId, userId)) !== null,
      getUserPushPreferences: async (workspaceId, userId) => {
        const {
          notificationLevel,
          pushActions,
          pushReminderMinutes,
          pushQuickReaction,
          quietOutsideWorkingHours,
          workSchedule,
          timezone,
        } = await userPreferencesService.getPreferences(workspaceId, userId)
        return {
          notificationLevel,
          pushActions,
          pushReminderMinutes,
          pushQuickReaction,
          quietOutsideWorkingHours,
          workSchedule,
          timezone,
        }
      },
      isOutsideWorkingHours: async (workspaceId, userId, preferences, at) => {
        const [user, workspaceSettings] = await Promise.all([
          UserRepository.findById(pool, workspaceId, userId),
          workspaceSettingsService.getSettings(workspaceId),
        ])
        const outside = isOutsideWorkingHours({
          userSchedule: preferences.workSchedule,
          workspaceSchedule: workspaceSettings.defaultWorkSchedule,
          deviceTimezone: user?.timezone ?? null,
          preferenceTimezone: preferences.timezone,
          now: at,
        })
        if (outside === null) {
          logger.warn({ workspaceId, userId }, "Quiet hours skipped: no valid timezone for the user")
          return false
        }
        return outside
      },
      isNotificationPaused: async (workspaceId, userId) => {
        const user = await UserRepository.findById(pool, workspaceId, userId)
        if (!user) return false
        return (
          resolveNotificationPause({
            statusEmoji: user.statusEmoji,
            statusText: user.statusText,
            statusExpiresAt: user.statusExpiresAt ? user.statusExpiresAt.toISOString() : null,
            statusPausesNotifications: user.statusPausesNotifications,
            notificationsPausedUntil: user.notificationsPausedUntil
              ? user.notificationsPausedUntil.toISOString()
              : null,
            notificationsPausedIndefinitely: user.notificationsPausedIndefinitely,
          }) !== null
        )
      },
      getStreamType: async (workspaceId, streamId) => {
        const stream = await streamService.getStreamById(workspaceId, streamId)
        return stream?.type ?? null
      },
      getWorkosUserId: async (workspaceId, userId) => {
        const user = await UserRepository.findById(pool, workspaceId, userId)
        return user?.workosUserId ?? null
      },
      resolveActivityPush: (params) => activityService.resolvePushSource(params),
      resolveFiredReminder: (params) => savedMessagesService.resolveFiredReminder(params),
      isRewrapOutstanding: (params) => enclaveClaimService.isRewrapOutstanding(params),
      findAnalyticsConsentGrant: (db, workspaceId, userId) =>
        userPreferencesService.findAnalyticsConsentGrant(db, workspaceId, userId),
      isE2eRootedStream: async (db, workspaceId, streamId) =>
        (await E2eStreamsRepository.excludeE2eRootedStreamIds(db, [{ workspaceId, streamId }])).length === 0,
    },
  })
  const systemMessageService = new SystemMessageService({ pool, createMessage: createInternalMessage })

  const commandRegistry = new CommandRegistry()
  commandRegistry.register(new InviteCommand({ pool, streamService }))
  commandRegistry.register(new RepliesCommand({ pool }))
  commandRegistry.register(new ThreadCommand())

  const apiKeyService = config.useStubAuth ? new StubApiKeyService() : new WorkosApiKeyService(config.workos)
  const labelAssignmentService = new LabelAssignmentService({ pool, labelService, botChannelService })
  const labelMessageService = new LabelMessageService({ pool, botChannelService })
  const decisionService = new DecisionService({ pool, botChannelService })
  const idempotencyService = new IdempotencyService({ pool })

  const workspaceAuthzService = new WorkspaceAuthzService({ pool })
  const userApiKeyService = new UserApiKeyServiceImpl(pool, workspaceAuthzService)
  const sandboxSessionTokenService = new SandboxSessionTokenService({ pool })

  const voiceTranscriptionService = new VoiceTranscriptionService({
    pool,
    userPreferencesService,
    spendGate,
    costService,
    modelRegistry,
  })
  const transcription = createTranscription({
    elevenlabs: config.ai.elevenLabsApiKey ? { apiKey: config.ai.elevenLabsApiKey } : undefined,
    deepgram: config.ai.deepgramApiKey ? { apiKey: config.ai.deepgramApiKey } : undefined,
    assemblyai: config.ai.assemblyAiApiKey ? { apiKey: config.ai.assemblyAiApiKey } : undefined,
    soniox: config.ai.sonioxApiKey ? { apiKey: config.ai.sonioxApiKey } : undefined,
    modelRegistry,
  })

  const cloudflareRealtime: RealtimeMediaApi | null = config.cloudflareRealtime.enabled
    ? new CloudflareRealtimeApi(config.cloudflareRealtime)
    : null
  const turnIssuer = config.cloudflareTurn.enabled
    ? new CloudflareTurnIssuer({
        keyId: config.cloudflareTurn.keyId,
        apiToken: config.cloudflareTurn.apiToken,
        apiBase: config.cloudflareTurn.apiBase,
      })
    : null
  const callService = new CallService({
    pool,
    featureFlagService,
    cloudflare: cloudflareRealtime,
    turnIssuer,
    emptyGraceMs: config.calls.emptyGraceMs,
  })
  const callSweeper = createCallSweeper(callService, { intervalMs: config.calls.sweepIntervalMs })

  const botApiKeyService = new BotApiKeyService(pool, userApiKeyService)
  const incomingWebhookService = new IncomingWebhookService({ pool, streamService, eventService, userApiKeyService })

  const enclaveRuntimesService = new EnclaveRuntimesService(pool)

  const enclaveClaimService = new EnclaveClaimService({
    pool,
    storage,
    userPreferencesService,
    spendGate,
    modelPlacement: { modelRegistry, aiResidency, loadModelEntitlements },
  })

  const enclaveClaimNudge = config.enclaveInternalApiKey ? new EnclaveClaimNudge({ listenPool: pools.listen }) : null

  const botRuntimeService = new BotRuntimeService({ pool, streamService, labelAssignmentService })

  const workspaceIntegrationService = new WorkspaceIntegrationService({
    pool,
    github: config.github,
    githubApiBaseUrl: config.githubApiBaseUrl,
    linear: config.linear,
    region: config.region,
  })
  const emojiImportService = new EmojiImportService({
    pool,
    storage,
    githubClients: workspaceIntegrationService,
    guardedReader: createGuardedReader("Emoji Import"),
  })
  const linkPreviewService = new LinkPreviewService({ pool, streamService, memoExplorerService, delegationService })
  const linkFaviconService = new LinkFaviconService({ pool })
  const giphyService = new GiphyService({ config: config.giphy })

  const logShipper = config.posthog
    ? attachPostHogLogShipping({
        config: config.posthog,
        service: "backend",
        region: config.region,
        environment: config.environment,
      })
    : null
  const app = createApp({
    corsAllowedOrigins: config.corsAllowedOrigins,
    isProduction: config.isProduction,
    queryCounter,
  })
  const server = createServer(app)
  server.keepAliveTimeout = 65_000
  server.headersTimeout = 66_000
  const io = new SocketIOServer(server, {
    path: "/socket.io/",
    maxHttpBufferSize: MAX_INBOUND_PAYLOAD_BYTES,
    cors: {
      origin: createCorsOriginChecker(config.corsAllowedOrigins),
      credentials: true,
    },
  })
  io.adapter(createAdapter(pools.listen))

  const botRuntimeWriteOps = createBotRuntimeWriteOps({ pool, io, botRuntimeService, botChannelService })

  const boundaryExtractor = config.useStubBoundaryExtraction
    ? new StubBoundaryExtractor()
    : createBoundaryExtractor({ ai, configResolver, aiResidency, decisionsAvailability })
  const boundaryExtractionService = new BoundaryExtractionService(pool, boundaryExtractor, memoryHost)

  const mediaTools = resolveMediaTools()
  if (!mediaTools && config.isProduction) {
    throw new Error("ffmpeg and ffprobe must be on PATH in production (audio processing, video storyboards)")
  }
  if (!mediaTools) {
    logger.warn(
      "ffmpeg/ffprobe not on PATH: audio attachments are marked skipped and play from the raw upload, videos get no storyboard"
    )
  }
  const videoStoryboardService = new VideoStoryboardService({ pool, storage, tools: mediaTools })

  registerRoutes(app, {
    pool,
    io,
    poolMonitor,
    authService,
    sessionCookies,
    workspaceService,
    streamService,
    eventService,
    attachmentService,
    videoStoryboardService,
    searchService,
    searchQueryLogService,
    memoExplorerService,
    preparedRecall,
    conversationService,
    boundaryExtractionService,
    userPreferencesService,
    workspaceSettingsService,
    featureFlagService,
    platformAdminService,
    sidebarConfigService,
    userE2eKeysService,
    invitationService,
    activityService,
    syncService,
    savedMessagesService,
    savedSuggestionsService,
    scheduledMessagesService,
    agentFollowUpService,
    personaConfigService,
    delegationService,
    docService,
    docAgentService,
    decisionService,
    idempotencyService,
    subagentService,
    draftsService,
    onboardingService,
    labelService,
    labelAssignmentService,
    labelMessageService,
    streamConnectionService,
    streamConnectionExportService,
    streamConnectionImportService,
    streamConnectionWriteService,
    streamConnectionForwardService,
    pushService,
    perfDiagnosticsService,
    uploadTarget: { s3Client, bucket: config.s3.bucket },
    commandRegistry,
    avatarService,
    rateLimiterConfig: config.rateLimits,
    corsAllowedOrigins: config.corsAllowedOrigins,
    allowDevAuthRoutes: config.useStubAuth && !config.isProduction,
    internalApiKey: config.internalApiKey,
    enclaveInternalApiKey: config.enclaveInternalApiKey,
    bridgeApiKey: config.bridge?.apiKey ?? null,
    apiKeyService,
    botChannelService,
    linkPreviewService,
    linkFaviconService,
    jobQueue,
    giphyService,
    workspaceIntegrationService,
    workspaceAuthzService,
    workosOrgService,
    userApiKeyService,
    sandboxSessionTokenService,
    voiceTranscriptionService,
    callService,
    callsCloudflareEnabled: config.cloudflareRealtime.enabled,
    callsTurnEnabled: config.cloudflareTurn.enabled,
    enclaveRuntimesService,
    enclaveClaimService,
    enclaveClaimNudge,
    botApiKeyService,
    incomingWebhookService,
    botRuntimeService,
    botRuntimeWriteOps,
    storage,
    emojiImportService,
    ai,
    modelRegistry,
    controlPlaneClient,
    region: config.region,
    costService,
    accessLogService,
    analyticsReporter,
    posthog: config.posthog,
  })

  const userSocketRegistry = new UserSocketRegistry()
  const botSocketRegistry = new BotSocketRegistry({
    graceMs: 30_000,
    onInstanceOffline: async (key, disconnectedAt) => {
      try {
        await withWorkspaceScope(key.workspaceId, () =>
          BotRuntimeInstanceRepository.markOffline(pools.main, { ...key, disconnectedAt })
        )
      } catch (err) {
        logger.error({ err, ...key }, "markOffline failed after grace window")
      }
    },
  })

  attachBotNamespace({
    io,
    botRuntimeService,
    botRuntimeWriteOps,
    botApiKeyService,
    botSocketRegistry,
    accessLogService,
  })

  registerSocketHandlers(io, {
    pool,
    authService,
    sessionCookies,
    streamService,
    pushService,
    workspaceService,
    userSocketRegistry,
    sessionAbortRegistry,
    jobQueue,
    accessLogService,
    subscribeCoalesceMs: config.accessLog.subscribeCoalesceMs ?? DEFAULT_SUBSCRIBE_COALESCE_MS,
  })

  const polishTranscript = createPolishTranscript({ ai })
  const decideBoundaryScope = createDecideVoiceBoundaryScope({ ai })
  registerVoiceGateway(io, {
    authService,
    sessionCookies,
    voiceTranscriptionService,
    transcription,
    userPreferencesService,
    workspaceSettingsService,
    polishTranscript,
    decideBoundaryScope,
  })

  registerCallGateway(io, {
    authService,
    sessionCookies,
    callService,
    pool,
    cloudflareEnabled: config.cloudflareRealtime.enabled,
  })

  const serverId = serverInstanceId()

  const memoService = config.useStubAI
    ? new StubMemoService()
    : createMemoService({
        pool,
        ai,
        configResolver,
        messageFormatter,
        host: memoryHost,
        decisionsAvailability,
        embeddingService,
        analyticsReporter,
      })

  const workspaceAgent = new WorkspaceAgent({
    pool,
    ai,
    configResolver,
    embeddingService,
    peopleResolver: config.useStubAI
      ? new StubPeopleResolver()
      : new PeopleResolver({ ai, residency: aiResidency, availability: decisionsAvailability }),
  })

  const generalResearcher = new GeneralResearcher({ ai, configResolver })

  const traceEmitter = new TraceEmitter({ io, pool })
  const sessionCompactionService = new SessionCompactionService({
    pool,
    summarizer: new ModelCompactionSummarizer({ ai, configResolver }),
    budgetChars: SESSION_COMPACTION_BUDGET_CHARS,
  })
  const reflectiveCaptureService = new ReflectiveCaptureService({ pool, memoService })

  let sandboxRunner: SandboxRunner | null = null
  if (config.sandboxRunner?.kind === "docker") sandboxRunner = new DockerSandboxRunner({ apiPort: config.port })
  if (config.sandboxRunner?.kind === "railway") sandboxRunner = new RailwaySandboxRunner(config.sandboxRunner)
  const sandboxService = sandboxRunner ? new SandboxService({ pool, runner: sandboxRunner }) : null
  logger.info(
    { sandboxRunner: config.sandboxRunner?.kind ?? null },
    sandboxService ? "run_command sandboxes enabled" : "run_command withheld: SANDBOX_RUNNER unset"
  )

  const personaAgent = new PersonaAgent({
    configResolver,
    aiResidency,
    loadModelEntitlements,
    decisionsAvailability,
    pool,
    ai,
    traceEmitter,
    sessionAbortRegistry,
    userPreferencesService,
    workspaceAgent,
    generalResearcher,
    searchService,
    preparedRecall,
    attachmentService,
    memoExplorerService,
    storage,
    modelRegistry,
    workspaceIntegrationService,
    sandbox: sandboxService
      ? {
          service: sandboxService,
          workspaceSettings: workspaceSettingsService,
          sessionTokens: sandboxSessionTokenService,
        }
      : undefined,
    webSearchEngines: createWebSearchEngines(config.ai.webSearchKeys),
    guideArticles: loadGuideArticles(),
    pageBrowser: config.ai.browserbaseApiKey ? createBrowserbasePageBrowser(config.ai.browserbaseApiKey) : undefined,
    injectionScreen: config.useStubAI
      ? undefined
      : new InjectionScreen({ ai, residency: aiResidency, availability: decisionsAvailability }),
    webSearchJudge: config.useStubAI
      ? undefined
      : new WebSearchJudge({ ai, residency: aiResidency, availability: decisionsAvailability }),
    stubResponse: config.useStubCompanion
      ? "This is a stub response from the companion. The real AI integration is disabled."
      : undefined,
    createMessage,
    editMessage,
    deleteMessage,
    addReaction,
    removeReaction,
    createThread,
    scheduleFollowUp: async ({
      initiatingUserId,
      workspaceId,
      streamId,
      personaId,
      sessionId,
      sourceConversationId,
      note,
      scheduledFor,
    }) => {
      const result = await agentFollowUpService.schedule({
        workspaceId,
        streamId,
        requestedStreamId: streamId,
        initiatingUserId,
        personaId,
        sessionId,
        sourceConversationId,
        note,
        scheduledFor,
      })
      return result.ok
        ? {
            ok: true,
            followUpId: result.followUp.id,
            scheduledFor: result.followUp.scheduledFor,
            pendingCount: result.pendingCount,
            limit: result.limit,
          }
        : { ok: false, reason: "cap_reached", pendingCount: result.pendingCount, limit: result.limit }
    },
    listFollowUps: async ({ workspaceId, streamId }) => {
      const rows = await agentFollowUpService.listPending({ workspaceId, streamId })
      return rows.map((r) => ({ followUpId: r.id, note: r.note, scheduledFor: r.scheduledFor }))
    },
    cancelFollowUp: async ({ workspaceId, streamId, followUpId }) => {
      const cancelled = await agentFollowUpService.cancel({ workspaceId, streamId, id: followUpId })
      return cancelled ? { ok: true, followUpId: cancelled.id } : { ok: false }
    },
    updateFollowUp: async ({ initiatingUserId, workspaceId, streamId, followUpId, note, scheduledFor }) => {
      const result = await agentFollowUpService.update({
        workspaceId,
        streamId,
        requestedStreamId: streamId,
        initiatingUserId,
        id: followUpId,
        note,
        scheduledFor,
      })
      return result.ok
        ? {
            ok: true,
            followUpId: result.followUp.id,
            note: result.followUp.note,
            scheduledFor: result.followUp.scheduledFor,
          }
        : { ok: false, reason: result.reason }
    },
    loadFollowUp: ({ workspaceId, followUpId }) => agentFollowUpService.getById({ workspaceId, followUpId }),
    docAgent: docAgentService,
    updateBrief: async ({
      initiatingUserId,
      workspaceId,
      streamId,
      requestedStreamId,
      personaId,
      content,
      reason,
      expectedVersion,
    }) => {
      const result = await streamBriefService.updateGenerated({
        workspaceId,
        streamId,
        content,
        expectedVersion,
        updatedByKind: AuthorTypes.PERSONA,
        updatedById: personaId,
        reason,
        principal: { kind: "user", userId: initiatingUserId },
        requestedStreamId,
      })
      return result.outcome === "updated"
        ? { ok: true, version: result.brief.version }
        : {
            ok: false,
            reason: "version_conflict",
            currentContent: result.current?.content ?? null,
            currentVersion: result.current?.version ?? 0,
          }
    },
    delegateTask: async ({
      initiatingUserId,
      workspaceId,
      streamId,
      personaId,
      sessionId,
      sourceConversationId,
      accessibleStreamIds,
      title,
      brief,
      contextRefs,
    }) => {
      const { accepted, dropped } = await validateDelegationContextRefs({
        pool,
        workspaceId,
        accessibleStreamIds,
        refs: contextRefs,
      })
      const delegation = await delegationService.createGenerated(
        { kind: "user", userId: initiatingUserId },
        {
          workspaceId,
          streamId,
          sessionId,
          sourceConversationId,
          createdByKind: AuthorTypes.PERSONA,
          createdById: personaId,
          title,
          brief,
          contextRefs: accepted,
          requestedStreamId: streamId,
        }
      )
      return { ok: true, delegationId: delegation.id, droppedRefs: dropped }
    },
    loadActiveSubagentRun: ({ workspaceId, threadStreamId }) =>
      subagentService.findActiveByThreadStream({ workspaceId, threadStreamId }),
    loadSubagentModels: async ({ workspaceId, userId }) => {
      const [workspaceSettings, userPreferences, isOffered] = await Promise.all([
        workspaceSettingsService.getSettings(workspaceId),
        userPreferencesService.getPreferences(workspaceId, userId),
        loadWorkspaceModelOffer(workspaceId),
      ])
      return resolveSubagentModels({ workspaceSettings, userPreferences, isOffered })
    },
    delegateToModel: ({ invokingUserId, ...params }) =>
      startSubagent(subagentDelegationDeps, { ...params, createdBy: invokingUserId }),
    reportSubagentBack: async ({ workspaceId, subagentId, resultMessageId }) => {
      const completed = await subagentService.reportBack({ workspaceId, id: subagentId, resultMessageId })
      return completed ? { ok: true, subagentId: completed.id } : { ok: false, reason: "already_closed" }
    },
    failSubagentForThread: ({ client, workspaceId, threadStreamId, reason }) =>
      subagentService.failByThreadStreamInTransaction(client, { workspaceId, threadStreamId, reason }),
    noteSubagentSpoke: ({ client, workspaceId, threadStreamId, at }) =>
      subagentService.noteAgentSpokeInTransaction(client, { workspaceId, threadStreamId, at }),
    saveMemo: async ({
      initiatingUserId,
      workspaceId,
      streamId,
      sessionId,
      sourceStreamIds,
      provenanceStreamIds,
      audience,
      requiresBrowse,
      title,
      abstract,
      keyPoints,
      tags,
      knowledgeType,
      sourceMessageIds,
      invokingUserId,
      scope,
    }) => {
      const result = await memoService.saveMemoGenerated(
        { kind: "user", userId: initiatingUserId },
        {
          workspaceId,
          streamId,
          sessionId,
          sourceStreamIds,
          provenanceStreamIds,
          audience,
          requiresBrowse,
          title,
          abstract,
          keyPoints,
          tags,
          knowledgeType,
          sourceMessageIds,
          invokingUserId,
          scope,
        }
      )
      return result.ok
        ? { ok: true, memoId: result.memoId, title: result.title, deduped: result.deduped, scope: result.scope }
        : { ok: false }
    },
  })
  const personaAgentWorker = createPersonaAgentWorker({ agent: personaAgent, serverId, pool, jobQueue })
  const personaAgentOnDLQ: OnDLQHook<PersonaAgentJobData> = async (querier, job) => {
    if (!job.data.subagentRunId) return
    await subagentService.failByThreadStreamInTransaction(querier, {
      workspaceId: job.data.workspaceId,
      threadStreamId: job.data.streamId,
      reason: SubagentFailureReasons.KICKOFF_FAILED,
      runId: job.data.subagentRunId,
    })
  }
  jobQueue.registerHandler(JobQueues.PERSONA_AGENT, personaAgentWorker, {
    hooks: { onDLQ: personaAgentOnDLQ },
    tier: QueueTiers.INTERACTIVE,
    fairness: QueueFairness.NONE,
  })

  const contextBagPrecomputeWorker = createContextBagPrecomputeWorker({ pool, ai })
  jobQueue.registerHandler(JobQueues.CONTEXT_BAG_PRECOMPUTE, contextBagPrecomputeWorker, {
    tier: QueueTiers.INTERACTIVE,
    fairness: QueueFairness.NONE,
  })

  jobQueue.registerHandler(JobQueues.DYNAMIC_NAMING_EVALUATE, createDynamicNamingWorker(dynamicNamingService), {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  jobQueue.registerHandler(
    JobQueues.DOC_ACTIVITY_ROLLUP,
    createDocActivityWorker(new DocActivityService({ pool, jobQueue, botChannelService })),
    { tier: QueueTiers.LIGHT, fairness: QueueFairness.NONE }
  )

  jobQueue.registerHandler(
    JobQueues.DOC_MENTION_SETTLE,
    createDocMentionWorker(new DocMentionService({ pool, jobQueue })),
    { tier: QueueTiers.LIGHT, fairness: QueueFairness.NONE }
  )

  const embeddingWorker = createMessageEmbeddingWorker({ pool, embeddingService, streams: memoryHost.streams })
  jobQueue.registerHandler(JobQueues.MESSAGE_EMBEDDING_GENERATE, embeddingWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  const attachmentEmbeddingWorker = createAttachmentEmbeddingWorker({ pool, embeddingService })
  jobQueue.registerHandler(JobQueues.ATTACHMENT_EMBED, attachmentEmbeddingWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  const conversationEmbeddingWorker = createConversationEmbeddingWorker({
    pool,
    embeddingService,
    streams: memoryHost.streams,
  })
  jobQueue.registerHandler(JobQueues.CONVERSATION_EMBEDDING_GENERATE, conversationEmbeddingWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  const boundaryExtractionWorker = createBoundaryExtractionWorker({ pool, service: boundaryExtractionService })
  jobQueue.registerHandler(JobQueues.BOUNDARY_EXTRACT, boundaryExtractionWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  const stalenessSweepWorker = createStalenessSweepWorker({ pool })
  jobQueue.registerHandler(JobQueues.CONVERSATION_STALENESS_SWEEP, stalenessSweepWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  const attachmentUploadSweepWorker = createAttachmentUploadSweepWorker({ attachmentService })
  jobQueue.registerHandler(JobQueues.ATTACHMENT_UPLOAD_SWEEP, attachmentUploadSweepWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  jobQueue.registerHandler(
    JobQueues.PUBLIC_API_IDEMPOTENCY_SWEEP,
    createIdempotencySweepWorker({ idempotencyService }),
    { tier: QueueTiers.LIGHT, fairness: QueueFairness.NONE }
  )

  if (bridgeClient && streamConnectionPullService && streamConnectionProfileService) {
    jobQueue.registerHandler(
      JobQueues.STREAM_CONNECTION_SWEEP,
      createStreamConnectionSweepWorker({ streamConnectionImportService }),
      { tier: QueueTiers.LIGHT, fairness: QueueFairness.NONE }
    )
    jobQueue.registerHandler(
      JobQueues.STREAM_CONNECTION_PULL,
      createStreamConnectionPullWorker({ streamConnectionPullService }),
      { tier: QueueTiers.LIGHT, fairness: QueueFairness.WORKSPACE }
    )
    jobQueue.registerHandler(
      JobQueues.STREAM_CONNECTION_PROFILES,
      createStreamConnectionProfilesWorker({ streamConnectionProfileService }),
      { tier: QueueTiers.LIGHT, fairness: QueueFairness.WORKSPACE }
    )
    jobQueue.registerHandler(
      JobQueues.STREAM_CONNECTION_COPY_ATTACHMENT,
      createStreamConnectionCopyAttachmentWorker({
        pool,
        bridgeClient,
        attachmentService,
        storage,
      }),
      {
        tier: QueueTiers.HEAVY,
        fairness: QueueFairness.WORKSPACE,
        maxRetries: 20,
        hooks: { onDLQ: createStreamConnectionCopyAttachmentOnDLQ({ attachmentService }) },
      }
    )
  }

  const memoBatchCheckWorker = createMemoBatchCheckWorker({ pool, memoService, jobQueue })
  const memoBatchProcessWorker = createMemoBatchProcessWorker({ pool, memoService, jobQueue })
  jobQueue.registerHandler(JobQueues.MEMO_BATCH_CHECK, memoBatchCheckWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })
  jobQueue.registerHandler(JobQueues.MEMO_BATCH_PROCESS, memoBatchProcessWorker, {
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.WORKSPACE,
  })

  const commandWorker = createCommandWorker({ pool, commandRegistry })
  jobQueue.registerHandler(JobQueues.COMMAND_EXECUTE, commandWorker, {
    tier: QueueTiers.INTERACTIVE,
    fairness: QueueFairness.NONE,
  })

  const imageCaptionService = config.useStubAI
    ? new StubImageCaptionService(pool)
    : new ImageCaptionService({ pool, ai, storage, configResolver })
  const imageCaptionWorker = createImageCaptionWorker({ imageCaptionService })
  jobQueue.registerHandler(JobQueues.IMAGE_CAPTION, imageCaptionWorker, {
    hooks: { onDLQ: createAttachmentFailedOnDLQ() },
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.NONE,
  })

  const imageThumbnailService = new ImageThumbnailService({ pool, storage })
  const imageThumbnailWorker = createImageThumbnailWorker({ imageThumbnailService })
  jobQueue.registerHandler(JobQueues.IMAGE_THUMBNAIL, imageThumbnailWorker, {
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.NONE,
  })

  const pdfProcessingService = config.useStubAI
    ? new StubPdfProcessingService({ pool })
    : new PdfProcessingService({ pool, ai, storage, jobQueue })
  const pdfPrepareWorker = createPdfPrepareWorker({ pdfProcessingService })
  const pdfPageWorker = createPdfPageWorker({ pdfProcessingService })
  const pdfAssembleWorker = createPdfAssembleWorker({ pdfProcessingService })
  jobQueue.registerHandler(JobQueues.PDF_PREPARE, pdfPrepareWorker, {
    hooks: { onDLQ: createAttachmentFailedOnDLQ() },
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.NONE,
  })
  jobQueue.registerHandler(JobQueues.PDF_PROCESS_PAGE, pdfPageWorker, {
    hooks: { onDLQ: createAttachmentFailedOnDLQ() },
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.NONE,
  })
  jobQueue.registerHandler(JobQueues.PDF_ASSEMBLE, pdfAssembleWorker, {
    hooks: { onDLQ: createAttachmentFailedOnDLQ() },
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.NONE,
  })

  const textProcessingService = config.useStubAI
    ? new StubTextProcessingService({ pool })
    : new TextProcessingService({ pool, ai, storage })
  const textProcessingWorker = createTextProcessingWorker({ textProcessingService })
  jobQueue.registerHandler(JobQueues.TEXT_PROCESS, textProcessingWorker, {
    hooks: { onDLQ: createAttachmentFailedOnDLQ() },
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.NONE,
  })

  const wordProcessingService = config.useStubAI
    ? new StubWordProcessingService({ pool })
    : new WordProcessingService({ pool, ai, storage })
  const wordProcessingWorker = createWordProcessingWorker({ wordProcessingService })
  jobQueue.registerHandler(JobQueues.WORD_PROCESS, wordProcessingWorker, {
    hooks: { onDLQ: createAttachmentFailedOnDLQ() },
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.NONE,
  })

  const excelProcessingService = config.useStubAI
    ? new StubExcelProcessingService({ pool })
    : new ExcelProcessingService({ pool, ai, storage })
  const excelProcessingWorker = createExcelProcessingWorker({ excelProcessingService })
  jobQueue.registerHandler(JobQueues.EXCEL_PROCESS, excelProcessingWorker, {
    hooks: { onDLQ: createAttachmentFailedOnDLQ() },
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.NONE,
  })

  const videoTranscodingService = config.mediaConvert.enabled
    ? new VideoTranscodingService({
        pool,
        mediaConvertClient: new ThreaMediaConvertClient({
          s3Config: config.s3,
          mediaConvertConfig: config.mediaConvert,
        }),
      })
    : new StubVideoTranscodingService(pool)
  const videoSubmitWorker = createVideoTranscodeSubmitWorker({ videoTranscodingService, jobQueue })
  const videoCheckWorker = createVideoTranscodeCheckWorker({ videoTranscodingService, jobQueue })
  jobQueue.registerHandler(JobQueues.VIDEO_TRANSCODE_SUBMIT, videoSubmitWorker, {
    hooks: { onDLQ: createVideoTranscodeOnDLQ("Moved to DLQ after exhausting retries") },
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.NONE,
  })
  jobQueue.registerHandler(JobQueues.VIDEO_TRANSCODE_CHECK, videoCheckWorker, {
    hooks: { onDLQ: createVideoTranscodeOnDLQ("Check job moved to DLQ after exhausting retries") },
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.NONE,
  })

  const audioProcessingService = mediaTools
    ? new AudioProcessingService({ pool, storage, tools: mediaTools })
    : new StubAudioProcessingService(pool)
  jobQueue.registerHandler(JobQueues.AUDIO_PROCESS, createAudioProcessWorker({ audioProcessingService }), {
    hooks: { onDLQ: createAudioProcessOnDLQ() },
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.NONE,
    maxRetries: 3,
  })
  jobQueue.registerHandler(JobQueues.VIDEO_STORYBOARD, createVideoStoryboardWorker({ videoStoryboardService }), {
    hooks: { onDLQ: createVideoStoryboardOnDLQ() },
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.NONE,
    maxRetries: 3,
  })

  const avatarProcessingService = new AvatarProcessingService(pool, avatarService)
  const avatarProcessWorker = createAvatarProcessWorker({ avatarProcessingService })
  const avatarProcessOnDLQ = createAvatarProcessOnDLQ()
  jobQueue.registerHandler(JobQueues.AVATAR_PROCESS, avatarProcessWorker, {
    hooks: { onDLQ: avatarProcessOnDLQ },
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  jobQueue.registerHandler(JobQueues.EMOJI_IMPORT_READ, createEmojiImportReadWorker({ emojiImportService }), {
    hooks: { onDLQ: createEmojiImportReadOnDLQ() },
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })
  jobQueue.registerHandler(JobQueues.EMOJI_IMPORT_STAGE, createEmojiImportStageWorker({ emojiImportService }), {
    hooks: { onDLQ: createEmojiImportStageOnDLQ() },
    tier: QueueTiers.HEAVY,
    fairness: QueueFairness.WORKSPACE,
  })
  jobQueue.registerHandler(JobQueues.EMOJI_IMPORT_SWEEP, createEmojiImportSweepWorker({ emojiImportService }), {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  const linkPreviewWorker = createLinkPreviewWorker({
    linkPreviewService,
    linkFaviconService,
    workspaceIntegrationService,
  })
  jobQueue.registerHandler(JobQueues.LINK_PREVIEW_EXTRACT, linkPreviewWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  const githubWebhookWorker = createGithubWebhookWorker({
    pool,
    linkPreviewService,
    workspaceIntegrationService,
    jobQueue,
  })
  jobQueue.registerHandler(JobQueues.GITHUB_WEBHOOK_PROCESS, githubWebhookWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  const githubPreviewRefreshWorker = createGithubPreviewRefreshWorker({
    linkPreviewService,
    workspaceIntegrationService,
    jobQueue,
  })
  jobQueue.registerHandler(JobQueues.GITHUB_PREVIEW_REFRESH, githubPreviewRefreshWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  const linkPreviewVisibleRefreshWorker = createLinkPreviewVisibleRefreshWorker({
    linkPreviewService,
    workspaceIntegrationService,
  })
  jobQueue.registerHandler(JobQueues.LINK_PREVIEW_VISIBLE_REFRESH, linkPreviewVisibleRefreshWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  jobQueue.registerHandler(JobQueues.LINK_FAVICON_ENSURE, createLinkFaviconEnsureWorker({ linkFaviconService }), {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  const savedReminderWorker = createSavedReminderWorker({ savedMessagesService })
  jobQueue.registerHandler(JobQueues.SAVED_REMINDER_FIRE, savedReminderWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  if (pushService.isEnabled()) {
    jobQueue.registerHandler(JobQueues.PUSH_DELIVER, createPushDeliverWorker({ pushService }), {
      hooks: { onDLQ: createPushDeliverOnDLQ({ pushService }) },
      tier: QueueTiers.LIGHT,
      fairness: QueueFairness.NONE,
      maxRetries: 10,
      privateLogs: true,
    })
    jobQueue.registerHandler(JobQueues.PUSH_SESSION_EXPIRED, createPushSessionExpiredWorker({ pushService }), {
      tier: QueueTiers.LIGHT,
      fairness: QueueFairness.NONE,
      privateLogs: true,
    })
  }

  const scheduledMessageSendWorker = createScheduledMessageSendWorker({ scheduledMessagesService })
  jobQueue.registerHandler(JobQueues.SCHEDULED_MESSAGE_SEND, scheduledMessageSendWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  registerThreaBackfills({
    embeddingService,
    streams: memoryHost.streams,
    workspaceIntegrationService,
    linkFaviconService,
  })
  jobQueue.registerHandler(
    JobQueues.BACKFILL_PLAN,
    createBackfillPlanWorker({ pool, chunkQueueName: JobQueues.BACKFILL_CHUNK }),
    {
      tier: QueueTiers.LIGHT,
      fairness: QueueFairness.NONE,
    }
  )
  jobQueue.registerHandler(JobQueues.BACKFILL_CHUNK, createBackfillChunkWorker({ pool }), {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  const agentFollowUpFireWorker = createAgentFollowUpFireWorker({ agentFollowUpService })
  const agentFollowUpOnDLQ: OnDLQHook<AgentFollowUpFireJobData> = async (querier, job, error) => {
    await AgentFollowUpRepository.markFailed(querier, job.data.workspaceId, job.data.followUpId, error.message)
  }
  jobQueue.registerHandler(JobQueues.AGENT_FOLLOW_UP_FIRE, agentFollowUpFireWorker, {
    hooks: { onDLQ: agentFollowUpOnDLQ },
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  const sessionCompactWorker = createSessionCompactWorker({ sessionCompactionService })
  jobQueue.registerHandler(JobQueues.AGENT_SESSION_COMPACT, sessionCompactWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  const reflectiveCaptureWorker = createReflectiveCaptureWorker({ reflectiveCaptureService })
  jobQueue.registerHandler(JobQueues.AGENT_REFLECTIVE_CAPTURE, reflectiveCaptureWorker, {
    tier: QueueTiers.LIGHT,
    fairness: QueueFairness.NONE,
  })

  await withSystemScope(async () => {
    await jobQueue.start()

    scheduleManager.start()
    if (!config.skipBackgroundMaintenance) cleanupWorker.start()
    agentSessionMetrics.start()
    callSweeper.start()

    if (!config.useStubAI) {
      for (const { queue, intervalSeconds } of memoryCronSchedules) {
        await jobQueue.schedule(queue, intervalSeconds, { workspaceId: SYSTEM_JOB_WORKSPACE_ID }, null)
      }
    }
    if (!config.skipBackgroundMaintenance) {
      await jobQueue.schedule(JobQueues.ATTACHMENT_UPLOAD_SWEEP, 900, { workspaceId: SYSTEM_JOB_WORKSPACE_ID }, null)
      await jobQueue.schedule(JobQueues.EMOJI_IMPORT_SWEEP, 3600, { workspaceId: SYSTEM_JOB_WORKSPACE_ID }, null)
      await jobQueue.schedule(
        JobQueues.PUBLIC_API_IDEMPOTENCY_SWEEP,
        3600,
        { workspaceId: SYSTEM_JOB_WORKSPACE_ID },
        null
      )
    }
    if (bridgeClient) {
      await jobQueue.schedule(
        JobQueues.STREAM_CONNECTION_SWEEP,
        config.streamConnectionSweepIntervalSeconds ?? STREAM_CONNECTION_SWEEP_INTERVAL_SECONDS,
        { workspaceId: SYSTEM_JOB_WORKSPACE_ID },
        null
      )
    }
  })

  const outboxDispatcher = new OutboxDispatcher({ listenPool: pools.listen, outboxPool: pools.main })

  const botNamespace = io.of("/bot")
  const broadcastHandler = new BroadcastHandler(pools.realtime, io, botNamespace)
  const companionHandler = new CompanionHandler(pool, jobQueue)
  const enclaveDispatchHandler = config.enclaveInternalApiKey ? new EnclaveDispatchHandler(pool) : null
  const contextBagPrecomputeHandler = new ContextBagPrecomputeHandler(pool, jobQueue)
  const dynamicNamingHandler = new DynamicNamingOutboxHandler(pool, dynamicNamingScheduler, dynamicNamingService)
  const docActivityHandler = new DocActivityOutboxHandler(pool, jobQueue)
  const docMentionHandler = new DocMentionOutboxHandler(pool, jobQueue)
  const emojiUsageHandler = new EmojiUsageHandler(pool)
  const analyticsOutboxHandler = config.posthog ? new AnalyticsOutboxHandler(pool, analyticsReporter) : null
  const embeddingHandler = new MessageEmbeddingHandler(pool, jobQueue, memoryHost.streams)
  const boundaryExtractionHandler = new BoundaryExtractionHandler(pool, jobQueue, memoryHost.streams)
  const memoAccumulatorHandler = new MemoAccumulatorHandler(pool, memoryHost.streams)
  const commandHandler = new CommandHandler(pool, jobQueue)
  const mentionInvokeHandler = new MentionInvokeHandler(pool, jobQueue)
  const agentMessageMutationHandler = new AgentMessageMutationHandler(pool, jobQueue, eventService)
  const attachmentUploadedHandler = new AttachmentUploadedHandler(pool, jobQueue)
  const attachmentEmbeddingHandler = new AttachmentEmbeddingHandler(pool, jobQueue)
  const conversationEmbeddingHandler = new ConversationEmbeddingHandler(pool, jobQueue, memoryHost.streams)
  const systemMessageOutboxHandler = new SystemMessageOutboxHandler(pool, systemMessageService)
  const activityFeedHandler = new ActivityFeedHandler(pool, activityService)
  const botInvocationOutboxHandler = new BotInvocationOutboxHandler(pool, botRuntimeService, eventService)
  const pushNotificationHandler = pushService.isEnabled()
    ? new PushNotificationHandler({ pool: pools.realtime, pushService })
    : null
  const callRingPushHandler = pushService.isEnabled()
    ? new CallRingPushHandler({ pool: pools.realtime, pushService })
    : null
  const linkPreviewOutboxHandler = new LinkPreviewOutboxHandler(pool, jobQueue)
  const shadowSyncHandler =
    controlPlaneClient && config.region
      ? new InvitationShadowSyncHandler(pool, controlPlaneClient, config.region)
      : null
  if (config.region && !controlPlaneClient) {
    logger.warn(
      "Region is set but no control-plane client is configured (missing controlPlaneUrl/internalApiKey) — GitHub route-sync events will be swallowed and installations won't register webhook routes"
    )
  }
  const githubRouteSyncHandler = config.region ? new GithubRouteSyncHandler(pool, controlPlaneClient) : null
  const workspaceIdentitySyncHandler = controlPlaneClient
    ? new WorkspaceIdentitySyncHandler(pool, controlPlaneClient)
    : null
  const outboxHandlers: (OutboxHandler & { ensureListener(): Promise<void> })[] = [
    broadcastHandler,
    companionHandler,
    contextBagPrecomputeHandler,
    dynamicNamingHandler,
    docActivityHandler,
    docMentionHandler,
    emojiUsageHandler,
    embeddingHandler,
    boundaryExtractionHandler,
    memoAccumulatorHandler,
    commandHandler,
    mentionInvokeHandler,
    agentMessageMutationHandler,
    attachmentUploadedHandler,
    attachmentEmbeddingHandler,
    conversationEmbeddingHandler,
    systemMessageOutboxHandler,
    activityFeedHandler,
    botInvocationOutboxHandler,
    linkPreviewOutboxHandler,
    ...(enclaveDispatchHandler ? [enclaveDispatchHandler] : []),
    ...(pushNotificationHandler ? [pushNotificationHandler] : []),
    ...(callRingPushHandler ? [callRingPushHandler] : []),
    ...(shadowSyncHandler ? [shadowSyncHandler] : []),
    ...(githubRouteSyncHandler ? [githubRouteSyncHandler] : []),
    ...(workspaceIdentitySyncHandler ? [workspaceIdentitySyncHandler] : []),
    ...(analyticsOutboxHandler ? [analyticsOutboxHandler] : []),
    ...(bridgeClient ? [new StreamConnectionPokeHandler(pool, bridgeClient)] : []),
  ]

  for (const handler of outboxHandlers) {
    await withSystemScope(() => handler.ensureListener())
    outboxDispatcher.register(handler)
  }

  const outboxRetentionWorker = new OutboxRetentionWorker(pool, {
    listenerIds: outboxHandlers.map((handler) => handler.listenerId),
  })

  const queueRetentionWorker = new QueueRetentionWorker(pool)

  const accessLogPartitionWorker = new PartitionMaintenanceWorker(pools.owner, {
    parentTable: "access_log",
    retainMonths: 13,
    aheadMonths: 2,
    intervalMs: 6 * 60 * 60 * 1000,
  })

  await withSystemScope(async () => {
    await outboxDispatcher.start()
    if (!config.skipBackgroundMaintenance) {
      outboxRetentionWorker.start()
      queueRetentionWorker.start()
      accessLogPartitionWorker.start()
    }
    await enclaveClaimNudge?.start()
  })

  const syncLogReconciliationWorker = new SyncLogReconciliationWorker({ pool, io })
  await withSystemScope(() => syncLogReconciliationWorker.start())

  const syncHeartbeatWorker = new SyncHeartbeatWorker({ pool, io })
  withSystemScope(() => syncHeartbeatWorker.start())

  const syncLogRetentionWorker = new SyncLogRetentionWorker({ pool })
  if (!config.skipBackgroundMaintenance) withSystemScope(() => syncLogRetentionWorker.start())

  const perfCaptureRetentionWorker = new PerfCaptureRetentionWorker({ pool })
  if (!config.skipBackgroundMaintenance) withSystemScope(() => perfCaptureRetentionWorker.start())

  const queueDepthSampler = new QueueDepthSampler({ pool, metrics: queueDepthMetrics })
  if (!config.skipBackgroundMaintenance) withSystemScope(() => queueDepthSampler.start())

  const orphanSessionCleanup = createOrphanSessionCleanup(pools.main, io, {
    onSessionFailed: (tx, session) =>
      subagentService
        .failByThreadStreamInTransaction(tx, {
          workspaceId: session.workspaceId,
          threadStreamId: session.streamId,
          reason: SubagentFailureReasons.SESSION_ORPHANED,
        })
        .then(() => undefined),
  })
  withSystemScope(() => orphanSessionCleanup.start())

  const delegationExpirySweep = createDelegationExpirySweep(delegationService)
  withSystemScope(() => delegationExpirySweep.start())
  const decisionExpirySweep = createDecisionExpirySweep(decisionService)
  withSystemScope(() => decisionExpirySweep.start())

  const subagentExpirySweep = createSubagentExpirySweep(subagentService)
  withSystemScope(() => subagentExpirySweep.start())

  const pushSessionCleanup = createPushSessionCleanup(pushService)
  withSystemScope(() => {
    pushSessionCleanup.start()
    pushTelemetry.start()
  })

  const voiceSessionSweeper = createVoiceSessionSweeper(voiceTranscriptionService)
  withSystemScope(() => voiceSessionSweeper.start())

  await new Promise<void>((resolve) => {
    server.listen(config.port, "0.0.0.0", () => {
      logger.info({ port: config.port }, "Server started")
      resolve()
    })
  })

  const stop = async () => {
    if (config.fastShutdown) {
      logger.info("Fast shutdown mode - skipping graceful shutdown")
      server.close()
      io.close()
      return
    }

    logger.info("Shutting down server...")
    poolMonitor.stop()
    orphanSessionCleanup.stop()
    delegationExpirySweep.stop()
    decisionExpirySweep.stop()
    subagentExpirySweep.stop()
    pushSessionCleanup.stop()
    voiceSessionSweeper.stop()
    callSweeper.stop()
    agentSessionMetrics.stop()
    openRouterPriceCatalog.stop()
    await scheduleManager.stop()
    await cleanupWorker.stop()
    await outboxRetentionWorker.stop()
    await queueRetentionWorker.stop()
    await accessLogPartitionWorker.stop()
    await syncLogReconciliationWorker.stop()
    await syncHeartbeatWorker.stop()
    await syncLogRetentionWorker.stop()
    await perfCaptureRetentionWorker.stop()
    await queueDepthSampler.stop()
    await outboxDispatcher.stop()
    await enclaveClaimNudge?.stop()
    await jobQueue.stop()
    logger.info("Closing socket.io...")

    await Promise.race([
      new Promise<void>((resolve) => io.close(() => resolve())),
      new Promise<void>((resolve) =>
        setTimeout(() => {
          logger.warn("Socket.io close timed out, continuing...")
          resolve()
        }, 5000)
      ),
    ])

    logger.info("Closing HTTP server...")
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
    }
    pushTelemetry.stop()
    await analyticsReporter.shutdown()
    await logShipper?.shutdown()
    logger.info("Closing database pools...")
    await accessLogService.drain()
    await pools.listen.end()
    await pools.realtime.end()
    await pools.main.end()
    await pools.owner.end()
    logger.info("Server stopped")
  }

  return {
    server,
    io,
    pools,
    jobQueue,
    poolMonitor,
    port: config.port,
    fastShutdown: config.fastShutdown,
    analyticsReporter,
    stop: () => withSystemScope(stop),
  }
}
