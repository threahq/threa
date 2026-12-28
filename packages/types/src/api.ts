import type {
  StreamType,
  Visibility,
  LabelableResourceType,
  CompanionMode,
  MemoryMode,
  SavedStatus,
  SavedSuggestionStatus,
  AuthorType,
  ScheduledMessageStatus,
  E2eKeyWrapRecipientKind,
  AgentStepType,
  KnowledgeType,
  DelegationStatus,
  DecisionOptionTone,
  DecisionRequestStatus,
  DelegationReopenReason,
  SubagentStatus,
  ShareFlavor,
  BotRuntimeKind,
} from "./constants"
import type { WorkspaceInvitableRole } from "./workspace-permissions"
import type { AgentApprovalCard } from "./agent-approvals"
import type { ContextBag, ContextIntent, ContextRefKind } from "./context-bag"
import type { SharedMessageSlot, SlotMap } from "./slots"
import type { UserId } from "./ids"
import type { JSONContent } from "./prosemirror"
import type { ConnectedWorkspace } from "./stream-connections"
import type {
  Stream,
  StreamWithPreview,
  StreamEvent,
  StreamMember,
  Label,
  LabelAssignment,
  Workspace,
  User,
  WorkspaceInvitation,
  Persona,
  Bot,
  ActorCopy,
  BoardView,
  ThreadSummary,
} from "./domain"
import type { DateFormat, TimeFormat, UserPreferences } from "./preferences"
import type { WorkspaceSettings } from "./workspace-settings"
import type { FeatureFlagLayers } from "./feature-flags"
import type { SidebarConfig } from "./sidebar"
import type { ToolPrivacyCategory, ToolPrivacyPolicy } from "./tool-privacy"
import type { WorkspacePermissionSlug } from "./workspace-permissions"

export const MAX_SEARCH_PHRASES = 5

export const MAX_SEARCH_REFINES = 5
export const MAX_SEARCH_REFINE_CHARS = 200

export const SEARCH_REFINEMENT_KINDS = ["more", "drop"] as const
export type SearchRefinementKind = (typeof SEARCH_REFINEMENT_KINDS)[number]

export type SearchRefinement = string | { kind: SearchRefinementKind; conversationId: string }

export const SEARCH_CLICK_KINDS = ["message", "conversation", "memo"] as const
export type SearchClickKind = (typeof SEARCH_CLICK_KINDS)[number]

export const SEARCH_CLUSTER_MATCHES = ["message", "topic", "memory"] as const
export type SearchClusterMatch = (typeof SEARCH_CLUSTER_MATCHES)[number]

interface CreateStreamInputBase {
  type: StreamType
  displayName?: string
  slug?: string
  descriptionJson?: JSONContent
  description?: string
  visibility?: Visibility
  companionMode?: CompanionMode
  companionPersonaId?: string
  parentStreamId?: string
  parentAnchorId?: string
  conversationId?: string
  memberIds?: string[]
  contextBag?: ContextBag
  allowedToolCategories?: ToolPrivacyPolicy
  draftId?: string
  agentBotId?: string
  agentModel?: string
}

export type CreateStreamInput =
  | (CreateStreamInputBase & {
      e2eEnabled: true
      e2eOwnerKeyId: string
    })
  | (CreateStreamInputBase & {
      e2eEnabled?: false
      e2eOwnerKeyId?: never
    })

export interface UpdateStreamInput {
  displayName?: string
  slug?: string
  descriptionJson?: JSONContent
  description?: string
  visibility?: Visibility
  companionMode?: CompanionMode
  companionPersonaId?: string
  memoryMode?: MemoryMode
  sealedNameCiphertext?: string | null
  sealedNameEnvelope?: unknown
}

export interface UpdateCompanionModeInput {
  companionMode: CompanionMode
  companionPersonaId?: string | null
}

export interface SetScratchpadAgentInput {
  botId: string | null
  model?: string | null
}

export interface StreamContextRefSource {
  streamId: string
  displayName: string | null
  slug: string | null
  type: string
  itemCount: number
}

export interface StreamContextRef {
  kind: ContextRefKind
  streamId: string
  conversationId: string | null
  fromMessageId: string | null
  toMessageId: string | null
  originMessageId: string | null
  source: StreamContextRefSource
}

export interface StreamContextBagPayload {
  bag: {
    id: string
    intent: ContextIntent
  } | null
  refs: StreamContextRef[]
}

export interface BotRuntimePresenceSummary {
  botId: string
  runtimeKind: string
  instanceId: string
  displayName: string | null
  status: "available" | "busy" | "offline" | "error"
  acceptingInvocations: boolean
  statusText: string | null
  lastSeenAt: string
  currentModel: string | null
  currentThinkingLevel: string | null
}

export interface BotSessionStarter {
  botId: string
  runtimeKind: BotRuntimeKind
  lastSeenAt: string
  modelSuggestions: CommandArgumentSuggestion[]
  commands: CommandInfo[]
  startModel: string | null
  startThinkingLevel: string | null
}

export interface BotSessionStarterEventPayload {
  workspaceId: string
  botId: string
  starter: BotSessionStarter | null
}

export interface BotRuntimeNoticeEventPayload {
  workspaceId: string
  streamId: string
  botId: string
  notice: "missing_session_link" | "session_start_failed"
  detail: string | null
}

export interface BotProfileStream {
  id: string
  type: StreamType
  slug: string | null
  displayName: string | null
  parentStreamId: string | null
}

export interface BotProfile {
  bot: Bot
  streams: BotProfileStream[]
  runtime: BotRuntimePresenceSummary | null
  canManage: boolean
}

export const STREAM_PREVIEW_HISTORY_MAX_STREAMS = 25

export type StreamPreviewHistory = Pick<
  StreamBootstrap,
  "stream" | "events" | "latestSequence" | "hasOlderEvents" | "snapshotAt" | "slots" | "sharedMessages"
> & { syncMode: "replace" }

export type StreamPreviewHistoryResult =
  | { streamId: string; status: 200; history: StreamPreviewHistory }
  | { streamId: string; status: 403; code: "FORBIDDEN" }
  | { streamId: string; status: 404; code: "NOT_FOUND" }

export interface StreamPreviewHistoryBatchResponse {
  results: StreamPreviewHistoryResult[]
}

export interface StreamBootstrap {
  stream: Stream
  events: StreamEvent[]
  members: StreamMember[]
  botMemberIds: string[]
  connectedWorkspaces: ConnectedWorkspace[]
  archivedAncestor?: { streamId: string; archivedAt: string } | null
  botRuntimePresence?: Record<string, BotRuntimePresenceSummary | null>
  commands?: CommandInfo[]
  membership: StreamMember | null
  readState?: StreamReadFrontier | null
  latestSequence: string
  snapshotAt?: string
  hasOlderEvents: boolean
  syncMode: "append" | "replace"
  threadStates?: Array<{
    anchorId: string
    threadId: string
    replyCount: number
    threadSummary: ThreadSummary | null
  }>
  unreadCount: number
  messageCount?: number
  mentionCount: number
  activityCount: number
  slots?: SlotMap
  sharedMessages?: Record<string, SharedMessageSlot>
  contextBag?: StreamContextBagPayload
  allowedToolCategories?: ToolPrivacyPolicy
  configuredToolCategories?: ToolPrivacyCategory[]
  activeCall?: StreamActiveCall | null
}

export interface EventsAroundResponse {
  events: StreamEvent[]
  hasOlder: boolean
  hasNewer: boolean
  slots?: SlotMap
  sharedMessages?: Record<string, SharedMessageSlot>
}

export interface EventsAroundDateResponse extends EventsAroundResponse {
  anchorMessageId: string | null
}

export interface SyncCatchUpEntry {
  syncId: string
  eventType: string
  payload: unknown
  createdAt: string
}

export interface SyncCatchUpResponse {
  entries: SyncCatchUpEntry[]
  head: string
  requiresBootstrap?: boolean
}

export interface SyncHeartbeatPayload {
  workspaceId: string
  head: string
}

export type ConversationDirective =
  | { intent: "new"; conversationId?: string }
  | { intent: "existing"; conversationId: string }
  | { intent: "threadFromMessage"; sourceConversationId: string }
  | { intent: "newSubtopic" }

export interface CreateMessageInputJson {
  streamId: string
  contentJson: JSONContent
  attachmentIds?: string[]
  clientMessageId?: string
  enqueue?: true
  metadata?: Record<string, string>
  conversation?: ConversationDirective
  confirmedPrivacyWarning?: boolean
}

export interface CreateDmMessageInputJson {
  dmUserId: string
  contentJson: JSONContent
  attachmentIds?: string[]
  clientMessageId?: string
  metadata?: Record<string, string>
  conversation?: ConversationDirective
  confirmedPrivacyWarning?: boolean
}

export interface CreateMessageInputMarkdown {
  streamId: string
  content: string
  attachmentIds?: string[]
  clientMessageId?: string
  enqueue?: true
  metadata?: Record<string, string>
}

export interface CreateDmMessageInputMarkdown {
  dmUserId: string
  content: string
  attachmentIds?: string[]
  clientMessageId?: string
  metadata?: Record<string, string>
}

export interface CreateMessageInputE2e {
  streamId: string
  ciphertext: string
  envelope: unknown
  e2eVersion: number
  attachmentIds?: string[]
  clientMessageId?: string
  enqueue?: true
}

export type CreateMessageInput = CreateMessageInputJson | CreateMessageInputMarkdown | CreateMessageInputE2e

export interface E2eKeyWrap {
  keyGeneration: number
  recipientKeyId: string
  recipientKind: E2eKeyWrapRecipientKind
  wrapEnc: string
  wrapCt: string
}

export interface E2eOwnerKeyWrapInput {
  wrapEnc: string
  wrapCt: string
}

export interface E2eKeyWrapsResponse {
  currentKeyGeneration: number
  wraps: E2eKeyWrap[]
  ownerUserId: string
  liveActorRecipients: E2eKeyRollRecipient[]
}

export interface E2eKeyRollRecipient {
  recipientKeyId: string
  recipientKind: E2eKeyWrapRecipientKind
  publicKey: string
}

export interface E2eKeyRoll {
  nextGeneration: number
  recipients: E2eKeyRollRecipient[]
}

export interface E2eActorMutationResponse {
  stream: Stream
  keyRoll: E2eKeyRoll | null
}

export type SetScratchpadAgentResponse = { stream: Stream } | E2eActorMutationResponse

export interface E2eKeyWrapInput {
  recipientKeyId: string
  recipientKind: E2eKeyWrapRecipientKind
  wrapEnc: string
  wrapCt: string
}

export interface E2eKeyRollInput {
  keyGeneration: number
  wraps: E2eKeyWrapInput[]
}

export interface E2eActorRewrapInput {
  keyGeneration: number
  wraps: (E2eKeyWrapInput & { keyGeneration?: number })[]
}

export interface EnclaveStreamEnvelope {
  v: number
  keyGeneration: number
  iv: string
  aad: string
}

export interface EnclaveSealedMessage {
  ciphertext: string
  envelope: EnclaveStreamEnvelope
}

export type EnclaveSealedThreadOpening = EnclaveSealedMessage & { role: "user" | "assistant" }

export interface EnclaveSealedStreamMessage extends EnclaveSealedMessage {
  messageId: string
  clientMessageId?: string
  authorId: string
  authorType: AuthorType
  authorName: string
  createdAt: string
}

export interface EnclaveMessageTemporal {
  timezone: string
  dateFormat: DateFormat
  timeFormat: TimeFormat
}

export interface EnclaveSskWrap {
  keyGeneration: number
  wrapEnc: string
  wrapCt: string
}

export interface SealedReply {
  messageId: string
  ciphertext: string
  envelope: EnclaveStreamEnvelope
}

export interface SealedComplete {
  reply?: SealedReply
  noResponse?: boolean
}

export interface EnclaveSealedSummary {
  ciphertext: string
  envelope: EnclaveStreamEnvelope
  lastSummarizedSequence: string
}

export interface SealedStep {
  stepId: string
  stepType: AgentStepType
  messageId?: string
  ciphertext: string
  envelope: EnclaveStreamEnvelope
  durationMs?: number
}

export interface SealedStepStart {
  stepId: string
  stepType: AgentStepType
  messageId?: string
  ciphertext?: string
  envelope?: EnclaveStreamEnvelope
}

export interface EnclaveSealedSubstep {
  stepType: AgentStepType
  ciphertext: string
  envelope: EnclaveStreamEnvelope
  stepId?: string
  snapshotCiphertext?: string
  snapshotEnvelope?: EnclaveStreamEnvelope
}

export interface EnclavePriorTranscript extends EnclaveSealedMessage {
  sessionId: string
}

export interface EnclaveSessionAssignment {
  sessionId: string
  workspaceId: string
  streamId: string
  triggerStreamId?: string
  callbackToken: string
  wraps: EnclaveSskWrap[]
  history: (EnclaveSealedStreamMessage & { sequence: string })[]
  threadOpening?: EnclaveSealedStreamMessage
  prompt: EnclaveSealedStreamMessage & { sequence?: string }
  temporal?: EnclaveMessageTemporal
  system: string
  systemVolatile?: string
  model: string
  fallbackModels?: string[]
  temperature?: number
  maxTokens?: number
  reply: { keyGeneration: number; senderId: string }
  trigger?: { messageId: string; authorName: string; authorType: AuthorType; createdAt: string }
  allowedToolCategories?: ToolPrivacyCategory[]
  attachmentCiphertexts?: { attachmentId: string; ciphertext: string }[]
  naming?: import("./enclave-naming").EnclaveNamingInstruction
  recentDigests?: (EnclaveSealedMessage & { completedAt: string; stepId?: string })[]
  maxChars?: number
  priorSummary?: EnclaveSealedMessage
  summaryCursor?: string
  priorTranscripts?: EnclavePriorTranscript[]
  deletedMessageIds?: string[]
}

export interface SealedTurnContext {
  callbackToken: string
  wraps: EnclaveSskWrap[]
  history: (EnclaveSealedMessage & { role: "user" | "assistant"; sequence: string })[]
  threadOpening?: EnclaveSealedThreadOpening
  prompt: EnclaveSealedMessage
  reply: { keyGeneration: number; senderId: string }
  trigger?: { messageId: string; authorName: string; authorType: AuthorType; createdAt: string }
}

export interface EnclaveSessionResult {
  messageIds: string[]
  model: string
  usage?: { promptTokens?: number; completionTokens?: number; cost?: number }
  lastProcessedSequence?: string
  sealedTranscript?: EnclaveSealedMessage
}

export interface EnclaveSessionFailure {
  errorName: string
  model?: string
  usage?: EnclaveSessionResult["usage"]
}

export interface EnclaveClaimResponse {
  assignment: EnclaveSessionAssignment
}

export interface EnclaveSessionHeartbeatResponse {
  abort: boolean
}

export interface EnclaveMidTurnMessage {
  messageId: string
  clientMessageId?: string
  sequence: string
  authorId: string
  authorType: AuthorType
  authorName: string
  createdAt: string
  ciphertext: string
  envelope: EnclaveStreamEnvelope
}

export interface EnclaveMidTurnMessagesResponse {
  messages: EnclaveMidTurnMessage[]
}

export type CreateDmMessageInput = CreateDmMessageInputJson | CreateDmMessageInputMarkdown

export interface UpdateMessageInputJson {
  contentJson: JSONContent
  confirmedPrivacyWarning?: boolean
}

export interface UpdateMessageInputMarkdown {
  content: string
  confirmedPrivacyWarning?: boolean
}

export type UpdateMessageInput = UpdateMessageInputJson | UpdateMessageInputMarkdown

export interface MoveMessagesToThreadInput {
  sourceStreamId: string
  targetMessageId: string
  messageIds: string[]
  leaseKey: string
}

export interface MoveMessagesToThreadResponse {
  sourceStreamId: string
  destinationStreamId: string
  targetMessageId: string
  movedMessageIds: string[]
  thread: Stream
  events: StreamEvent[]
  removedEventIds: string[]
  sourceTombstoneEvent: StreamEvent
}

export interface MovedMessagePreview {
  id: string
  authorId: string | null
  authorType: AuthorType | null
  contentMarkdown: string
  createdAt: string
}

export interface MessagesMovedEventPayload {
  sourceStreamId: string
  sourceStreamSlug: string | null
  sourceStreamDisplayName: string | null
  destinationStreamId: string
  destinationStreamSlug: string | null
  destinationStreamDisplayName: string | null
  messages: MovedMessagePreview[]
  vacatedBroadcastSequences?: string[]
}

export interface CapturedMemoSummary {
  memoId: string
  title: string
  knowledgeType: KnowledgeType
  sourceMessageIds: string[]
}

export interface MemosCapturedEventPayload {
  conversationId?: string
  memos: CapturedMemoSummary[]
}

export interface AgentFollowUpScheduledEventPayload {
  followUpId: string
  note: string
  scheduledFor: string
  sourceConversationId: string | null
}

export interface AgentFollowUpCancelledEventPayload {
  followUpId: string
}

export interface DelegationCreatedEventPayload {
  delegationId: string
  title: string
  brief: string
  contextRefs: string[]
  sourceConversationId: string | null
}

export interface DelegationStatusChangedEventPayload {
  delegationId: string
  status: DelegationStatus
  reason?: DelegationReopenReason
  claimedByLabel?: string | null
  resultMessageId?: string | null
  threadStreamId?: string | null
  statusNote?: string | null
}

export interface SubagentCreatedEventPayload {
  subagentId: string
  title: string
  model: string
  personaId: string
  threadStreamId: string
  createdBy: string
  sourceConversationId: string | null
}

export interface SubagentStatusChangedEventPayload {
  subagentId: string
  status: SubagentStatus
  statusNote?: string | null
  resultMessageId?: string | null
  lastAgentMessageAt?: string | null
}

export interface CallStartedEventPayload {
  callId: string
  mode: "video" | "audio_only"
  startedBy: string
  startedAt: string
}

export interface CallEndedEventPayload {
  callId: string
  durationMs: number
  participantUserIds: string[]
  endedReason: "completed" | "reaped"
}

export interface BotAccessRequestedEventPayload {
  requestId: string
  botId: string
  botName: string
  delegationId?: string
  delegationTitle?: string
  requestedByLabel?: string
}

export interface BotAccessStatusChangedEventPayload {
  requestId: string
  status: "approved" | "denied"
  resolvedBy?: string
  delegationId?: string
  delegationTitle?: string
}

export interface DecisionOption {
  id: string
  label: string
  tone: DecisionOptionTone
}

export interface DecisionResolution {
  optionId: string
  note?: string
  noteCiphertext?: string
  noteEnvelope?: EnclaveStreamEnvelope
  decidedBy: string
  decidedAt: string
}

export interface SealedDecisionContent {
  title: string
  bodyMarkdown?: string
  optionLabels: Record<string, string>
}

export interface DecisionRequest {
  id: string
  workspaceId: string
  streamId: string
  requesterBotId?: string
  requesterRuntimeSessionId?: string
  requesterInvocationId?: string
  requesterUserApiKeyId?: string
  title: string
  bodyMarkdown?: string
  options: DecisionOption[]
  ciphertext?: string
  envelope?: EnclaveStreamEnvelope
  allowNote: boolean
  externalRef?: string
  status: DecisionRequestStatus
  resolution?: DecisionResolution
  expiresAt?: string
  version: number
  createdAt: string
  updatedAt: string
}

export interface DecisionRequestedEventPayload {
  decisionId: string
  decision: DecisionRequest
  triggerMessageId?: string
  approval?: AgentApprovalCard
}

export interface DecisionResolvedEventPayload {
  decisionId: string
  status: DecisionRequestStatus
  resolution?: DecisionResolution
  version: number
}

export interface DelegationSummary {
  id: string
  streamId: string
  title: string
  status: DelegationStatus
  claimedByLabel: string | null
  resultMessageId: string | null
  statusNote: string | null
  createdEventId: string | null
  createdAt: string
  statusChangedAt: string
}

export interface ListDelegationsResponse {
  delegations: DelegationSummary[]
}

export interface SubagentSummary {
  id: string
  parentStreamId: string
  threadStreamId: string
  cardEventId: string
  personaId: string
  model: string
  title: string
  status: SubagentStatus
  statusNote: string | null
  resultMessageId: string | null
  createdAt: string
  statusChangedAt: string
}

export interface DescriptionSetEventPayload {
  descriptionMarkdown: string | null
}

export interface BriefUpdatedEventPayload {
  briefId: string
  version: number
  reason: string | null
}

export interface MovedFromProvenance {
  sourceStreamId: string
  sourceStreamSlug: string | null
  sourceStreamDisplayName: string | null
  movedAt: string
  movedBy: UserId
  movedByType: AuthorType
  moveTombstoneId: string
}

export interface ValidateMoveMessagesToThreadInput {
  sourceStreamId: string
  targetMessageId: string
  messageIds: string[]
}

export interface ValidateMoveMessagesToThreadResponse {
  leaseKey: string
  expiresAt: string
  destinationStreamId: string | null
  messageCount: number
}

export const REFERENCE_AUDIENCE_MAX_STREAM_IDS = 50

export type ReferenceAudienceTarget = { streamId: string } | { dmUserId: string }
export type ReferenceAudienceInput = ReferenceAudienceTarget & { streamIds: string[] }

export interface ReferenceAudience {
  streamId: string
  count: number
  sampleUserIds: string[]
}

export interface ReferenceAudienceResponse {
  audiences: ReferenceAudience[]
}

export interface UnsharedReference {
  messageId: string
  streamId: string
  sourceMessageId: string
  flavor: ShareFlavor
}

export interface UnsharedReferencesResponse {
  references: UnsharedReference[]
}

export interface CreateWorkspaceInput {
  name: string
  slug?: string
  region?: string
  timezone?: string
}

export const EMOJI_TYPES = ["native", "custom"] as const

export interface EmojiEntry {
  shortcode: string
  emoji: string
  type: (typeof EMOJI_TYPES)[number]
  group: string
  order: number
  aliases: string[]
  keywords?: string[]
  emoticons?: string[]
  id?: string
  imageUrl?: string
  createdBy?: string
  createdAt?: string
  pack?: EmojiPack
}

export interface EmojiPack {
  url: string
  repository?: { owner: string; name: string; path: string }
}

export const CUSTOM_EMOJI_NAME_PATTERN = /^[a-z0-9_+-]+$/
export const CUSTOM_EMOJI_NAME_MAX_LENGTH = 32
export const CUSTOM_EMOJI_MAX_PER_WORKSPACE = 2000
export const CUSTOM_EMOJI_MAX_FILE_BYTES = 50 * 1024 * 1024
export const CUSTOM_EMOJI_ACCEPTED_MIME_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const
export const CUSTOM_EMOJI_SIZE = 128

export const WORKSPACE_ICON_MAX_FILE_BYTES = 50 * 1024 * 1024
export const WORKSPACE_ICON_ACCEPTED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/svg+xml",
] as const

export interface EmojiCreatedPayload {
  workspaceId: string
  emoji: EmojiEntry
}

export interface EmojiDeletedPayload {
  workspaceId: string
  emojiId: string
  shortcode: string
}

export function emojiNameFromText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_+-]/g, "_")
    .slice(0, CUSTOM_EMOJI_NAME_MAX_LENGTH)
}

export function emojiNameFromFilename(filename: string): string {
  return emojiNameFromText(filename.replace(/\.[^.]*$/, ""))
}

export const EMOJI_IMPORT_MAX_ITEMS = 500
export const EMOJI_IMPORT_STATUSES = ["reading", "review", "failed"] as const
export type EmojiImportStatus = (typeof EMOJI_IMPORT_STATUSES)[number]
export const EMOJI_IMPORT_ITEM_STATUSES = ["pending", "staged", "failed", "imported", "unchanged"] as const
export type EmojiImportItemStatus = (typeof EMOJI_IMPORT_ITEM_STATUSES)[number]

export const EMOJI_IMPORT_FAILURES = {
  SOURCE_NOT_FOUND: "EMOJI_IMPORT_SOURCE_NOT_FOUND",
  SOURCE_FORBIDDEN: "EMOJI_IMPORT_SOURCE_FORBIDDEN",
  SOURCE_BLOCKED: "EMOJI_IMPORT_SOURCE_BLOCKED",
  RATE_LIMITED: "EMOJI_IMPORT_RATE_LIMITED",
  SOURCE_TOO_LARGE: "EMOJI_IMPORT_SOURCE_TOO_LARGE",
  MANIFEST_INVALID: "EMOJI_IMPORT_MANIFEST_INVALID",
  EMPTY: "EMOJI_IMPORT_EMPTY",
  FAILED: "EMOJI_IMPORT_FAILED",
  FETCH_FAILED: "EMOJI_IMPORT_FETCH_FAILED",
  FETCH_BLOCKED: "EMOJI_IMPORT_FETCH_BLOCKED",
} as const
export type EmojiImportFailureCode = (typeof EMOJI_IMPORT_FAILURES)[keyof typeof EMOJI_IMPORT_FAILURES]

export const EMOJI_NAME_TAKEN_CODE = "EMOJI_NAME_TAKEN"

export interface EmojiImport {
  id: string
  workspaceId: string
  sourceUrl: string
  status: EmojiImportStatus
  failureCode: string | null
  foundCount: number | null
  goneEmojiIds: string[]
  createdAt: string
}

export interface EmojiImportItem {
  emojiId: string
  importId: string
  position: number
  sourceRef: string
  name: string
  status: EmojiImportItemStatus
  failureCode: string | null
  imageUrl: string | null
  replacesEmojiId: string | null
  skippedBefore: boolean
}

export interface EmojiImportUpdatedPayload {
  workspaceId: string
  authorId: string
  import: EmojiImport
  items: EmojiImportItem[]
}

export interface EmojiImportedPayload {
  workspaceId: string
  emojis: EmojiEntry[]
}

export const CommandKinds = {
  SERVER: "server",
  CLIENT_ACTION: "client-action",
  BOT_RUNTIME: "bot-runtime",
} as const
export type CommandKind = (typeof CommandKinds)[keyof typeof CommandKinds]

export const CommandScopes = {
  WORKSPACE: "workspace",
  STREAM: "stream",
} as const
export type CommandScope = (typeof CommandScopes)[keyof typeof CommandScopes]

export interface CommandArgumentSuggestion {
  value: string
  label?: string
  description?: string
  provider?: string
  args?: CommandArgumentInfo[]
}

export interface CommandArgumentInfo {
  name: string
  required?: boolean
  description?: string
  suggestions?: CommandArgumentSuggestion[]
}

export interface CommandInfo {
  name: string
  description: string
  kind?: CommandKind
  scope?: CommandScope
  clientActionId?: string
  args?: CommandArgumentInfo[]
}

export interface GiphyGif {
  id: string
  title: string
  previewUrl: string
  width: number
  height: number
}

export interface GiphySearchResponse {
  items: GiphyGif[]
  nextOffset: number | null
}

export interface GiphyConfigResponse {
  enabled: boolean
}

export interface StreamReadFrontier {
  lastReadEventId: string | null
  lastReadSequence: string | null
  lastReadAt: string | null
}

export interface StreamReadFrontierSnapshot extends StreamReadFrontier {
  streamId: string
  lastReadOrdinal: number
}

export interface WorkspaceBootstrap {
  workspace: Workspace
  users: User[]
  streams: StreamWithPreview[]
  streamMemberships: StreamMember[]
  streamReadState?: Record<string, StreamReadFrontier>
  inboxHeldStreamIds?: string[]
  inboxArrivedAt?: Record<string, string>
  onboardingStreamId?: string | null
  dmPeers: Array<{ userId: string; streamId: string }>
  personas: Persona[]
  bots: Bot[]
  actorCopies?: ActorCopy[]
  otherWorkspaces?: ConnectedWorkspace[]
  emojis: EmojiEntry[]
  emojiWeights: Record<string, number>
  commands: CommandInfo[]
  unreadCounts: Record<string, number>
  messageCounts?: Record<string, number>
  readMessageIds?: Record<string, string[]>
  mentionCounts: Record<string, number>
  activityCounts: Record<string, number>
  unreadActivityCount: number
  unreadActivities?: Activity[]
  mutedStreamIds: string[]
  userPreferences: UserPreferences
  sidebarConfig: SidebarConfig
  boardViews?: BoardView[]
  labels: Label[]
  labelAssignments: LabelAssignment[]
  invitations?: WorkspaceInvitation[]
  viewerPermissions: WorkspacePermissionSlug[]
  workspaceSettings: WorkspaceSettings
  featureFlags?: FeatureFlagLayers
  analytics: { posthogToken: string; posthogHost: string } | null
  viewerIsPlatformAdmin?: boolean
  configuredToolCategories?: ToolPrivacyCategory[]
  syncHead?: string
  activeAgentSessions?: ActiveAgentSession[]
  archivedStreams?: Stream[]
  activeCalls?: ActiveCall[]
  sessionStarters?: BotSessionStarter[]
  sessionOnlyBotIds?: string[]
}

export interface ActiveAgentSession {
  sessionId: string
  streamId: string
  rootStreamId: string
  parentAnchorId?: string | null
  triggerMessageId?: string | null
  personaName: string
  startedAt: string
  currentStepType?: AgentStepType | null
  stepCount?: number
  messageCount?: number
  substep?: string | null
}

export interface ActiveCall {
  callId: string
  streamId: string
  rootStreamId: string
  mode: "video" | "audio_only"
  participantCount: number
}

export interface StreamActiveCall {
  callId: string
  mode: "video" | "audio_only"
  participantCount: number
  participantUserIds: string[]
  selfLiveParticipant: boolean
}

export interface PendingInvitation {
  id: string
  workspaceId: string
  workspaceName: string
  workspaceIconKey: string | null
  expiresAt: string | null
}

export interface SendInvitationsInput {
  emails: string[]
  role?: WorkspaceInvitableRole
}

export type InvitationSkipReason = "already_user" | "pending_invitation"

export interface SendInvitationsResponse {
  sent: WorkspaceInvitation[]
  skipped: Array<{ email: string; reason: InvitationSkipReason }>
}

export interface CreateInvitationLinkInput {
  role: "member"
  note?: string
  maxUses?: number | null
  expiresAt?: string | null
}

export interface UpdateInvitationLinkInput {
  maxUses?: number | null
  expiresAt?: string | null
}

export interface UpdateInvitationLinkResponse {
  invitation: WorkspaceInvitation
}

export interface CreateInvitationLinkResponse {
  invitation: WorkspaceInvitation
  token: string
}

export interface InvitationLinkLookupResponse {
  workspaceId: string
  workspaceName: string
  workspaceIconKey: string | null
  expiresAt: string | null
}

export interface ClaimInvitationLinkInput {
  token: string
  email: string
}

export interface ClaimInvitationLinkResponse {
  ok: true
  alreadyMember?: { workspaceId: string }
}

export interface InternalAcceptInvitationResponse {
  workspaceId: string
  needsWorkosMembership: boolean
}

export interface CompleteUserSetupInput {
  name?: string
  slug?: string
  timezone: string
  locale: string
}

export interface Activity {
  id: string
  workspaceId: string
  userId: string
  activityType: string
  streamId: string | null
  messageId: string | null
  actorId: string
  actorType: string
  context: Record<string, unknown>
  readAt: string | null
  createdAt: string
  isSelf: boolean
  emoji: string | null
}

export interface ActivityCreatedPayload {
  workspaceId: string
  targetUserId: string
  activity: {
    id: string
    activityType: string
    streamId: string
    messageId: string
    actorId: string
    actorType: string
    context: Record<string, unknown>
    createdAt: string
    isSelf: boolean
    emoji: string | null
  }
}

export interface ActivityReadPayload {
  workspaceId: string
  targetUserId: string
  activityIds: string[]
  streamIds: string[]
}

export interface MarkAsReadResponse {
  membership: StreamMember | null
  readState?: StreamReadFrontier | null
  lastReadOrdinal?: number | null
  readMessageIds?: string[] | null
  inboxHeld?: boolean | null
}

export interface MarkAllAsReadResponse {
  updatedStreamIds: string[]
  frontiers?: StreamReadFrontierSnapshot[]
}

export interface ClearInboxResponse {
  clearedStreamIds: string[]
  frontiers: StreamReadFrontierSnapshot[]
}

export interface DispatchCommandInput {
  command: string
  streamId: string
  clientCommandId?: string
  conversationId?: string
}

export interface DispatchCommandResponse {
  success: true
  commandId: string
  command: string
  args: string
  event: StreamEvent
}

export interface DispatchCommandError {
  success: false
  error: string
  availableCommands?: string[]
}

export interface CommandDispatchedPayload {
  commandId: string
  clientCommandId?: string
  name: string
  args: string
  status: "dispatched"
  conversationId?: string
  executionKind?: Extract<CommandKind, "server" | "bot-runtime">
}

export interface CommandCompletedPayload {
  commandId: string
  result?: unknown
  summary?: string
}

export interface CommandFailedPayload {
  commandId: string
  error: string
}

export interface CommandProgressPayload {
  commandId: string
  step: string
}

export interface AsideAnchoredEventPayload {
  asideId: string
  anchorId: string | null
  conversationId?: string
}

export interface DocCreatedEventPayload {
  docId: string
  createdBy: string
}

export interface DocMovedEventPayload {
  docId: string
  fromStreamId: string | null
  toStreamId: string | null
}

export interface DocMovePreviewResponse {
  losing: number
  gaining: number
}

export interface MoveDocInput {
  fromStreamId: string | null
  toStreamId: string | null
  visibility?: Visibility
}

export interface DocEditedEventPayload {
  seq: number
  touchedBlockIds: string[]
  reason?: string
}

export interface DocActivitySection {
  blockId: string
  kind: string
  markdown: string
}

export interface DocActivityEventPayload {
  docId: string
  actors: { actorId: string; actorType: AuthorType }[]
  sections: DocActivitySection[]
  removedBlockIds: string[]
  editCount: number
  reasons?: string[]
  fromSequence: string
  toSequence: string
}

export interface DocSection {
  blockId: string
  position: number
  kind: string
  markdown: string
  contentJson: JSONContent
}

export interface DocState {
  stream: Stream
  seq: number
  state: string
  sections: DocSection[]
}

export interface DocUpdateView {
  seq: number
  update: string
  actorId: string
  actorType: AuthorType
}

export interface DocUpdatesResponse {
  updates: DocUpdateView[]
  hasMore: boolean
}

export interface DocBlockThread {
  blockId: string
  threadId: string
  replyCount: number
}

export interface DocThreadsResponse {
  threads: DocBlockThread[]
}

export interface DocBacklink {
  docId: string
  title: string | null
  hostStreamId: string | null
  blockIds: string[]
}

export interface DocBacklinksResponse {
  backlinks: DocBacklink[]
}

export interface DocEditor {
  actorId: string
  actorType: AuthorType
  lastEditedAt: string
}

export interface DocListItem {
  id: string
  displayName: string | null
  createdAt: string
  parentStreamId: string | null
  lastEditedAt: string | null
  editors: DocEditor[]
}

export interface DocListResponse {
  docs: DocListItem[]
}

export interface DocSectionResponse {
  section: DocSection
}

export interface DocPostUpdateResult {
  seq: number
  applied: boolean
  touchedBlockIds: string[]
}

export interface DocUpdatedPayload extends DocUpdateView, DocEditedEventPayload {
  workspaceId: string
  streamId: string
}

export interface AIUsageSummary {
  totalCostUsd: number
  promptTokens: number
  cachedPromptTokens: number
  completionTokens: number
  totalTokens: number
  recordCount: number
}

export type AIUsageOrigin = "system" | "user"

export interface AIUsageByOrigin {
  origin: AIUsageOrigin
  totalCostUsd: number
  totalTokens: number
  recordCount: number
}

export interface AIUsageByUser {
  userId: string | null
  totalCostUsd: number
  totalTokens: number
  recordCount: number
}

export const AI_USAGE_CATEGORIES = ["memory", "conversation", "agents", "attachments", "other"] as const

export type AIUsageCategory = (typeof AI_USAGE_CATEGORIES)[number]

export interface AIUsageByFunction {
  functionId: string
  category: AIUsageCategory
  totalCostUsd: number
  totalTokens: number
  promptTokens: number
  cachedPromptTokens: number
  recordCount: number
}

export interface AIUsageByModel {
  model: string
  totalCostUsd: number
  totalTokens: number
  promptTokens: number
  cachedPromptTokens: number
  recordCount: number
}

export interface AIUsageByDay {
  date: string
  category: AIUsageCategory
  totalCostUsd: number
  totalTokens: number
  recordCount: number
}

export interface AIUsageRecord {
  id: string
  functionId: string
  model: string
  provider: string
  promptTokens: number | null
  completionTokens: number | null
  totalTokens: number | null
  costUsd: number
  userId: string | null
  sessionId: string | null
  createdAt: string
}

export interface AIUsageResponse {
  period: {
    start: string
    end: string
  }
  total: AIUsageSummary
  byOrigin: AIUsageByOrigin[]
  byUser: AIUsageByUser[]
  byFunction: AIUsageByFunction[]
  byModel: AIUsageByModel[]
  byDay: AIUsageByDay[]
}

export interface AIRecentUsageResponse {
  records: AIUsageRecord[]
}

export type AISpendStage = "agents" | "enrichment" | "core" | "embeddings"

export const AI_OPERATOR_CEILING_DEFAULT_USD = 100

export const AI_SPEND_STAGE_CUTOFFS: Record<AISpendStage, number> = {
  agents: 0.7,
  enrichment: 0.85,
  core: 0.95,
  embeddings: 1,
}

export const AI_SPEND_DENIAL_REASONS = [
  "operator_disabled",
  "workspace_unclaimed",
  "workspace_disabled",
  "workspace_limit",
  "user_disabled",
  "user_agent_allowance",
  "user_limit",
] as const
export type AISpendDenialReason = (typeof AI_SPEND_DENIAL_REASONS)[number]

export interface AIBudgetConfig {
  monthlyBudgetUsd: number
  alertThreshold50: boolean
  alertThreshold80: boolean
  alertThreshold100: boolean
  aiDisabled: boolean
  defaultUserAgentAllowanceUsd: number | null
  aiResidencyPinned: boolean
  operatorCeilingUsd: number
  operatorAiDisabled: boolean
}

export interface AIBudgetResponse {
  budget: AIBudgetConfig
  currentUsage: AIUsageSummary
  percentUsed: number
  nextReset: string
}

export interface UpdateAIBudgetInput {
  monthlyBudgetUsd?: number
  alertThreshold50?: boolean
  alertThreshold80?: boolean
  alertThreshold100?: boolean
  aiDisabled?: boolean
  aiResidencyPinned?: boolean
  defaultUserAgentAllowanceUsd?: number | null
}

export interface AIUserLimits {
  userId: string
  monthlyQuotaUsd: number | null
  agentAllowanceUsd: number | null
  aiDisabled: boolean
}

export interface AIUserLimitsListResponse {
  limits: AIUserLimits[]
}

export type SetAIUserLimitsInput = Omit<AIUserLimits, "userId">

export interface AIUserLimitsResponse {
  limits: AIUserLimits
}

export const DEVICE_KEY_LENGTH = 16

export interface SavedMessageView {
  id: string
  workspaceId: string
  userId: string
  messageId: string | null
  streamId: string | null
  conversationId: string | null
  status: SavedStatus
  title: string | null
  note: string | null
  remindAt: string | null
  reminderSentAt: string | null
  savedAt: string
  statusChangedAt: string
  message: SavedMessageSnapshot | null
  unavailableReason: "deleted" | "access_lost" | null
}

export interface SavedMessageSnapshot {
  authorId: string
  authorType: AuthorType
  contentJson: JSONContent
  contentMarkdown: string
  createdAt: string
  editedAt: string | null
  streamName: string | null
}

export interface SaveMessageInput {
  messageId?: string
  conversationId?: string
  title?: string
  note?: string
  remindAt?: string | null
}

export interface UpdateSavedMessageInput {
  status?: SavedStatus
  remindAt?: string | null
  title?: string
  note?: string | null
}

export interface SavedMessageListResponse {
  saved: SavedMessageView[]
  nextCursor: string | null
}

export interface SavedUpsertedPayload {
  workspaceId: string
  targetUserId: string
  saved: SavedMessageView
}

export interface BoardConversationHideChangedPayload {
  workspaceId: string
  targetUserId: string
  conversationId: string
  active: boolean
  hiddenAt?: string
}

export interface BoardStreamMuteChangedPayload {
  workspaceId: string
  targetUserId: string
  streamId: string
  active: boolean
}

export interface SavedDeletedPayload {
  workspaceId: string
  targetUserId: string
  savedId: string
  messageId: string | null
}

export interface SavedReminderFiredPayload {
  workspaceId: string
  targetUserId: string
  savedId: string
  messageId: string | null
  streamId: string | null
  saved: SavedMessageView
}

export interface SavedSuggestionView {
  id: string
  workspaceId: string
  userId: string
  streamId: string
  conversationId: string
  memoId: string | null
  title: string
  context: string | null
  sourceMessageIds: string[]
  dueAt: string | null
  status: SavedSuggestionStatus
  savedMessageId: string | null
  createdAt: string
  statusChangedAt: string
}

export interface SavedSuggestionListResponse {
  suggestions: SavedSuggestionView[]
  nextCursor: string | null
}

export interface AcceptSavedSuggestionResponse {
  suggestion: SavedSuggestionView
  saved: SavedMessageView
}

export interface SavedSuggestionUpsertedPayload {
  workspaceId: string
  targetUserId: string
  suggestion: SavedSuggestionView
}

export interface ScheduledMessageView {
  id: string
  workspaceId: string
  userId: string
  streamId: string
  parentMessageId: string | null
  contentJson: JSONContent
  contentMarkdown: string
  attachmentIds: string[]
  metadata: Record<string, string> | null
  scheduledFor: string
  status: ScheduledMessageStatus
  sentMessageId: string | null
  lastError: string | null
  editActiveUntil: string | null
  clientMessageId: string | null
  version: number
  createdAt: string
  updatedAt: string
  statusChangedAt: string
}

export interface ScheduleMessageInput {
  streamId: string
  parentMessageId?: string | null
  contentJson: JSONContent
  attachmentIds?: string[]
  metadata?: Record<string, string>
  scheduledFor: string
  clientMessageId?: string
  conversation?: ConversationDirective
  confirmedPrivacyWarning?: boolean
}

export interface UpdateScheduledMessageInput {
  contentJson?: JSONContent
  attachmentIds?: string[]
  metadata?: Record<string, string> | null
  scheduledFor?: string
  expectedVersion: number
  confirmedPrivacyWarning?: boolean
}

export interface LockScheduledMessageResponse {
  scheduled: ScheduledMessageView
  editActiveUntil: string
}

export interface ScheduledMessageListResponse {
  scheduled: ScheduledMessageView[]
  nextCursor: string | null
}

export interface ScheduledMessageUpsertedPayload {
  workspaceId: string
  targetUserId: string
  scheduled: ScheduledMessageView
}

export interface ScheduledMessageSentPayload {
  workspaceId: string
  targetUserId: string
  scheduledId: string
  sentMessageId: string
  streamId: string
  scheduled: ScheduledMessageView
}

export interface ScheduledMessageCancelledPayload {
  workspaceId: string
  targetUserId: string
  scheduledId: string
}

export type DraftScope = string

export function draftStreamScope(streamId: string): DraftScope {
  return `stream:${streamId}`
}

export function draftThreadScope(anchorId: string): DraftScope {
  return `thread:${anchorId}`
}

const ASIDE_DRAFT_SCOPE_PREFIX = "aside:"

export interface AsideDraftScope {
  asideId: string
  draftId: string
}

export function asideDraftScope(asideId: string, draftId: string): DraftScope {
  return `${ASIDE_DRAFT_SCOPE_PREFIX}${asideId}:${draftId}`
}

export function asideDraftScopePrefix(asideId: string): string {
  return `${ASIDE_DRAFT_SCOPE_PREFIX}${asideId}:`
}

export function parseAsideDraftScope(scope: string): AsideDraftScope | null {
  if (!scope.startsWith(ASIDE_DRAFT_SCOPE_PREFIX)) return null
  const [asideId, draftId, ...rest] = scope.slice(ASIDE_DRAFT_SCOPE_PREFIX.length).split(":")
  if (!asideId || !draftId || rest.length > 0) return null
  return { asideId, draftId }
}

export function isAsideDraftScope(scope: string): boolean {
  return parseAsideDraftScope(scope) !== null
}

export interface DraftCommand {
  name: string
  clientActionId: string | null
}

export interface Draft {
  id: string
  workspaceId: string
  userId: string
  scope: DraftScope
  rootStreamId: string | null
  contentJson: JSONContent | null
  contentMarkdown: string | null
  attachmentIds: string[]
  command: DraftCommand | null
  contextRefs: Record<string, unknown>[] | null
  ciphertext: string | null
  envelope: unknown | null
  e2eVersion: number | null
  version: number
  clientUpdatedAt: string
  stashedAt: string | null
  lastClientWriteId?: string | null
  createdAt: string
  updatedAt: string
}

export interface UpsertDraftInput {
  scope: DraftScope
  rootStreamId?: string | null
  expectedVersion: number
  writeId: string
  priorWriteIds?: string[]
  clientUpdatedAt: string
  contentJson?: JSONContent | null
  attachmentIds?: string[]
  command?: DraftCommand | null
  contextRefs?: Record<string, unknown>[] | null
  ciphertext?: string | null
  envelope?: unknown | null
  e2eVersion?: number | null
  stashedAt?: string | null
}

export interface UpsertDraftResponse {
  draft: Draft
  split: boolean
  originalId?: string
  keptDraft?: Draft
}

export interface ResolveDraftInput {
  expectedVersion: number
  supersededWriteIds?: string[]
}

export interface ResolveDraftResponse {
  resolved: boolean
}

export interface DeleteDraftInput {
  supersededWriteIds?: string[]
}

export const MAX_DRAFTS_PER_USER = 500

export interface DraftListResponse {
  drafts: Draft[]
}

export interface DraftUpsertedPayload {
  workspaceId: string
  targetUserId: string
  draft: Draft
}

export interface DraftDeletedPayload {
  workspaceId: string
  targetUserId: string
  draftId: string
}

export interface E2eRewrapNeededPayload {
  workspaceId: string
  targetUserId: string
  rootStreamId: string
}

export interface CreateLabelInput {
  name: string
  color: string
  emoji?: string | null
  description?: string | null
}

export interface UpdateLabelInput {
  name?: string
  color?: string
  emoji?: string | null
  description?: string | null
}

export interface LabelUpsertedPayload {
  workspaceId: string
  targetUserId: string
  label: Label
}

export interface LabelDeletedPayload {
  workspaceId: string
  targetUserId: string
  labelId: string
}

export interface LabelAssignedPayload {
  workspaceId: string
  targetUserId: string
  assignment: LabelAssignment
}

export interface LabelUnassignedPayload {
  workspaceId: string
  targetUserId: string
  labelId: string
  resourceType: LabelableResourceType
  resourceId: string
  userId: string
}
