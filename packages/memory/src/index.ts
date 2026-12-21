export type {
  MemoryHost,
  StreamGate,
  SharedTree,
  PartnerView,
  PartnerViewableMessage,
  AttachmentWithExtractionContext,
  MessageContext,
  LoadMessageContextParams,
  ContextEnrichment,
  ActorRef,
  ActorDirectory,
  SessionProvenance,
  CapturedMemo,
  CaptureTimeline,
  MemorySqlExtensions,
  MemoryQueryHost,
  WritePrincipal,
  WriteAuthority,
} from "./host"
export {
  openStreamAccessPolicy,
  openStreamAccess,
  openStreamGate,
  openWriteAuthorityFor,
  identityPartnerView,
  emptyContextEnrichment,
  openActorDirectory,
  noCaptureTimeline,
  nullSessionSql,
  openWriteAuthority,
  unpinnedResidency,
  openMemoryHost,
} from "./open-host"

export { MemoryOutboxRepository, isMemoryOutboxEventType } from "./outbox"
export type {
  ConversationCreatedOutboxPayload,
  ConversationUpdatedOutboxPayload,
  ConversationMessageAssignedOutboxPayload,
  ConversationMessageReassignedOutboxPayload,
  MemoCreatedOutboxPayload,
  MemoSharedChangedOutboxPayload,
  MemoryOutboxPayloadMap,
  MemoryOutboxEventType,
  MemoryOutboxEvent,
} from "./outbox"

export { MEMORY_MIGRATIONS_DIR } from "./migrations"

export { MemoryJobQueues, memoryCronSchedules } from "./jobs"
export type {
  MemoBatchCheckJobData,
  MemoBatchProcessJobData,
  BoundaryExtractionJobData,
  ConversationStalenessSweepJobData,
  ConversationEmbeddingJobData,
  MessageEmbeddingJobData,
  MemoryJobDataMap,
  MemoryJobSender,
} from "./jobs"

export { MEMORY_COMPONENT_PATHS, MEMORY_COMPONENT_DEFAULTS } from "./config-paths"

export { MessageFormatter, renderMessagesXml } from "./message-formatter"
export type {
  FormattableMessage,
  FormattableAttachment,
  RenderableMessage,
  RenderMessageOptions,
} from "./message-formatter"

export { renderLinkPreviewContext } from "./link-preview-context"
export type { LinkPreviewContext } from "./link-preview-context"

export { EMBEDDING_MODEL_ID } from "./memos/embedding-config"
export { EmbeddingService } from "./memos/embedding-service"
export type { EmbeddingServiceLike, EmbeddingServiceConfig, EmbeddingContext } from "./memos/embedding-service"
export { hashEmbeddingText, writeEmbeddingWithSourceHashGuard } from "./memos/embedding-write-guard"

export {
  ConversationRepository,
  SELECT_FIELDS as CONVERSATION_SELECT_FIELDS,
  mapRowToConversation,
  distinctAuthors,
} from "./conversations/repository"
export type {
  Conversation,
  ConversationRow,
  InsertConversationParams,
  SharedConversation,
  UpdateConversationParams,
} from "./conversations/repository"
export { MessageConversationStateRepository } from "./conversations/settling-repository"
export type { MessageConversationState, SettledByReason } from "./conversations/settling-repository"
export { settleMessagesOnEngagement, emitSettledConversationUpdates } from "./conversations/settling-service"
export { addStalenessFields } from "./conversations/staleness"
export type { ConversationWithStaleness } from "./conversations/staleness"
export { resolveConversationDelivery } from "./conversations/conversation-delivery"
export { readableByPartner, viewConversationsAsPartner } from "./conversations/partner-view"
export { resolveEventAnchoredParentConversationId } from "./conversations/parent-conversation"

export {
  createConversationAssigner,
  effectiveRootId,
  PROVISIONAL_ATTACH_WINDOW_MINUTES,
} from "./conversations/conversation-assigner"

export { BoundaryExtractionService } from "./conversations/boundary-extraction-service"
export { LLMBoundaryExtractor } from "./conversations/boundary-extraction/llm-extractor"
export { DecisionsBoundaryExtractor } from "./conversations/boundary-extraction/decisions-extractor"
export { ResidencyRoutedBoundaryExtractor } from "./conversations/boundary-extraction/residency-routed-extractor"
export { StubBoundaryExtractor } from "./conversations/boundary-extraction/stub-extractor"
export { createBoundaryExtractor } from "./conversations/boundary-extraction/create-boundary-extractor"
export type {
  BoundaryExtractor,
  ExtractionContext,
  ExtractionResult,
  ConversationSummary,
  CompletenessUpdate,
  MessageAssignment,
  Reassignment,
  ReplyTarget,
  SplitContext,
  SplitProposal,
  SplitGroup,
} from "./conversations/boundary-extraction/types"
export { DECISIONS_MODEL_ID } from "./decisions-model"
export {
  BOUNDARY_EXTRACTION_MODEL_ID,
  BOUNDARY_EXTRACTION_TEMPERATURE,
  SETTLING_CONFIDENCE_THRESHOLD,
  SETTLING_MAX_AGE_SECONDS,
} from "./conversations/boundary-extraction/config"
export { BoundaryExtractionHandler } from "./conversations/boundary-extraction-outbox-handler"
export type { BoundaryExtractionHandlerConfig } from "./conversations/boundary-extraction-outbox-handler"
export {
  createBoundaryExtractionWorker,
  deferWaitingPlacement,
  PlacementNotYetError,
} from "./conversations/boundary-extraction-worker"
export type { BoundaryExtractionWorkerDeps } from "./conversations/boundary-extraction-worker"

export { createStalenessSweepWorker } from "./conversations/staleness-sweep-worker"
export type { StalenessSweepWorkerDeps } from "./conversations/staleness-sweep-worker"

export { ConversationEmbeddingHandler } from "./conversations/embedding-outbox-handler"
export { createConversationEmbeddingWorker } from "./conversations/embedding-worker"
export {
  plan as planConversationEmbeddingBackfill,
  processChunk as processConversationEmbeddingChunk,
} from "./conversations/embedding-backfill"
export type { ConversationEmbeddingBackfillContext } from "./conversations/embedding-backfill"

export { MessageIndexRepository } from "./messages/repository"
export { MessageEmbeddingHandler } from "./messages/embedding-outbox-handler"
export { createMessageEmbeddingWorker } from "./messages/embedding-worker"
export { buildMessageEmbeddingText, loadMessageEmbeddingText, embedMessageWithContext } from "./messages/embedding-text"
export {
  plan as planMessageEmbeddingBackfill,
  processChunk as processMessageEmbeddingChunk,
} from "./messages/embedding-backfill"
export type { MessageEmbeddingBackfillContext } from "./messages/embedding-backfill"
export {
  plan as planMessageSearchConfigBackfill,
  processChunk as processMessageSearchConfigChunk,
} from "./messages/search-config-backfill"

export { MemoRepository } from "./memos/repository"
export type {
  Memo,
  InsertMemoParams,
  MemoCopy,
  UpdateMemoParams,
  MemoSearchFilters,
  MemoSearchResult,
  FullTextSearchParams,
  HybridSearchParams,
} from "./memos/repository"
export { audienceBrowses, memoAudienceVisibleSql } from "./memos/audience"
export type { MemoAudience } from "./memos/audience"
export { PendingItemRepository } from "./memos/pending-item-repository"
export type { PendingMemoItem, PendingItemVersion, QueuePendingItemParams } from "./memos/pending-item-repository"
export { MemoStreamStateRepository } from "./memos/stream-state-repository"
export type { MemoStreamState, StreamReadyToProcess } from "./memos/stream-state-repository"

export { classificationFingerprint } from "./memos/classification-fingerprint"
export { classifyMemoQueryIntent } from "./memos/query-intent"
export type { MemoQueryIntent, MemoQueryIntentResult } from "./memos/query-intent"

export { MemoClassifier, memoCaptureGate } from "./memos/classifier"
export type {
  ClassifiableConversation,
  ClassifierContext,
  ConversationClassification,
  ConversationClassifier,
  MemoCaptureGate,
} from "./memos/classifier"
export { DecisionsMemoClassifier } from "./memos/decisions-classifier"
export { ResidencyRoutedMemoClassifier } from "./memos/residency-routed-classifier"
export { StubMemoClassifier } from "./memos/classifier.stub"
export { Memorizer } from "./memos/memorizer"
export type { ConversationMemorizer, MemoContent, MemorizerContext } from "./memos/memorizer"
export { StubMemorizer } from "./memos/memorizer.stub"

export {
  MEMO_CLASSIFIER_MODEL_ID,
  MEMO_MEMORIZER_MODEL_ID,
  MEMO_TEMPERATURES,
  MEMO_GEM_CONFIDENCE_FLOOR,
  MEMO_MAX_FAILED_ATTEMPTS,
  MEMO_CONVERSATION_WINDOW_CHARS,
  MEMO_REFLECTIVE_MAX_MEMOS,
  memoItemSchema,
  resolveMemoSearchMode,
} from "./memos/config"
export type { MemoSearchMode } from "./memos/config"

export {
  ConversationMessagesChangedError,
  MemoService,
  resolveMemoScopeForStreamId,
  MEMO_CAPTURE_OUTCOME_EVENT,
} from "./memos/service"
export type {
  MemoServiceLike,
  MemoServiceConfig,
  ProcessResult,
  SaveMemoParams,
  SaveMemoResult,
  CaptureSessionReflectionParams,
  CaptureSessionReflectionResult,
} from "./memos/service"
export { StubMemoService } from "./memos/service.stub"
export { createMemoService } from "./memos/create-memo-service"

export { MemoExplorerService } from "./memos/explorer-service"
export type {
  MemoExplorerServiceDeps,
  MemoExplorerFilters,
  MemoExplorerPermissions,
  MemoExplorerSearchParams,
  MemoExplorerResult,
  MemoExplorerDetail,
  MemoExplorerSourceMessage,
  MemoStreamRef,
  MemoUpdateFields,
} from "./memos/explorer-service"

export { Reranker } from "./memos/reranker"
export type { RerankerLike, RerankCandidate, RerankContext, RerankerServiceConfig } from "./memos/reranker"
export { StubReranker } from "./memos/reranker.stub"
export { DecisionsRelevanceScorer, LLMRelevanceScorer } from "./memos/relevance-scorer"
export type { RelevanceScorerLike, RelevanceQuestion } from "./memos/relevance-scorer"
export { ResidencyRoutedRelevanceScorer } from "./memos/residency-routed-relevance-scorer"
export { StubAcceptingRelevanceScorer, StubRelevanceScorer } from "./memos/relevance-scorer.stub"
export { StubEmbeddingService } from "./memos/embedding-service.stub"

export {
  MemoAccumulatorHandler,
  retireMemosCitingDeletedMessage,
  queueMemoConversations,
} from "./memos/accumulator-outbox-handler"
export type { MemoAccumulatorHandlerConfig } from "./memos/accumulator-outbox-handler"
export { createMemoBatchCheckWorker, createMemoBatchProcessWorker } from "./memos/batch-worker"
export type { MemoBatchWorkerDeps } from "./memos/batch-worker"

export { registerMemoryBackfills } from "./backfills"
export {
  plan as planMemoSearchConfigBackfill,
  processChunk as processMemoSearchConfigChunk,
} from "./memos/search-config-backfill"
export {
  plan as planMemoSourceSpanBackfill,
  processChunk as processMemoSourceSpanChunk,
} from "./memos/source-span-backfill"

export { PreparedRecall, PREPARED_RECALL_EVENT, formatRecalledMemosBlock } from "./recall/prepared-recall"
export type { RecalledMemo, RecallSurface, PreparedRecallParams, RecallResult } from "./recall/prepared-recall"
export {
  PREPARED_RECALL_CONVERSATION_MESSAGES,
  PREPARED_RECALL_LLM_SCORER_TIMEOUT_MS,
  PREPARED_RECALL_QUESTION,
} from "./recall/config"
export type { RecallAsker, RecallConversation } from "./recall/config"

export { MessageSearchRepository } from "./search/repository"
export type { SearchResult, ResolvedFilters, MessageHybridSearchParams } from "./search/repository"
export { SearchService } from "./search/service"
export type {
  SemanticOutcome,
  SearchFilters,
  SearchParams,
  SearchPermissions,
  SearchServiceDependencies,
  SearchClustersResponse,
} from "./search/service"
export { hybridWeightsForQuery, SEARCH_HYBRID_LEG_LIMIT, SEARCH_RRF_K } from "./search/config"
export { SearchQueryExpander } from "./search/query-expansion"
export type { QueryExpanderLike } from "./search/query-expansion"
export { StubQueryExpander } from "./search/query-expansion.stub"
export { SearchRefiner } from "./search/refine"
export type { SearchRefinerLike } from "./search/refine"
export { StubSearchRefiner } from "./search/refine.stub"

export {
  searchMemosSchema,
  recallMemosSchema,
  memoSearchResultSchema,
  memoRecallSchema,
  memoDetailSchema,
  normalizeMemoSearchMode,
  serializeMemoSearchResult,
  serializeMemoDetail,
  serializeMemoRecall,
  searchQuerySchema,
  serializeSearchResult,
  serializeConversationForMessage,
  serializeSearchCluster,
} from "./wire"
export type { WireMemoSearchResult, WireMemoRecall, WireMemoDetail, WireMemoSourceMessage } from "./wire"
