import type {
  VideoStoryboardStatuses,
  BotTrait,
  StreamType,
  Visibility,
  LabelableResourceType,
  LabelActorType,
  CompanionMode,
  MemoryMode,
  StreamPurpose,
  AuthorType,
  ConversationIntent,
  EventType,
  WorkspaceRoleSlug,
  InvitationStatus,
  NotificationLevel,
  PersonaManagedBy,
  PersonaStatus,
  StorageProvider,
  ProcessingStatus,
  AttachmentSafetyStatus,
  AttachmentUploadStatus,
  ConversationStatus,
  DelegationStatus,
  BoardScopeStreamType,
  BoardLens,
  MemoType,
  KnowledgeType,
  MemoStatus,
  AuthoredByKind,
  MemoScope,
  PendingItemType,
  SourceType,
  ExtractionContentType,
  ExtractionSourceType,
  PdfSizeTier,
  TextFormat,
  TextSizeTier,
  InjectionStrategy,
  LinkPreviewContentType,
  LinkPreviewStatus,
  WorkspaceIntegrationProvider,
  WorkspaceIntegrationStatus,
  GitHubPreviewType,
  LinearPreviewType,
  VideoPreviewType,
  VideoPreviewProvider,
  BotRuntimeKind,
  WorkspaceTier,
  BotRuntimeSessionLinkStatus,
  BotRuntimeStatus,
  BotInvocationStatus,
  BotInvocationTrigger,
  BotInvocationCapability,
  E2eActorKind,
  TitleSource,
  StreamReadOnlyReason,
  BotInputUpdateMode,
  BotInvocationCancellationReason,
  MembershipEnded,
} from "./constants"
import type { ThreaDocument } from "./prosemirror"
import type { EnclaveSealedMessage, EnclaveSskWrap } from "./api"

export interface Workspace {
  id: string
  name: string
  slug: string
  region?: string
  tier: WorkspaceTier
  createdBy: string | null
  iconKey: string | null
  createdAt: string
  updatedAt: string
}

export interface User {
  id: string
  workspaceId: string
  workosUserId: string | null
  email: string | null
  role: WorkspaceRoleSlug
  slug: string
  name: string
  description: string | null
  avatarUrl: string | null
  timezone: string | null
  locale: string | null
  pronouns: string | null
  phone: string | null
  githubUsername: string | null
  statusEmoji: string | null
  statusText: string | null
  statusExpiresAt: string | null
  statusPausesNotifications: boolean
  notificationsPausedUntil: string | null
  notificationsPausedIndefinitely: boolean
  setupCompleted: boolean
  joinedAt: string
  originWorkspaceId?: string | null
  membershipEnded?: MembershipEnded
}

export function getAvatarUrl(
  workspaceId: string,
  avatarUrl: string | null | undefined,
  size: 256 | 64
): string | undefined {
  if (!avatarUrl) return undefined

  const match = avatarUrl.match(/^avatars\/([^/]+)\/([^/]+)\/([^/]+)$/)
  if (!match) {
    console.error(`Malformed avatarUrl: "${avatarUrl}" (expected avatars/{workspaceId}/{userId}/{timestamp})`)
    return undefined
  }

  const [, embeddedWorkspaceId, userId, timestamp] = match
  if (embeddedWorkspaceId !== workspaceId) {
    console.error(`avatarUrl workspaceId mismatch: key has "${embeddedWorkspaceId}" but received "${workspaceId}"`)
    return undefined
  }

  return `/api/workspaces/${workspaceId}/users/${userId}/avatar/${timestamp}.${size}.webp`
}

export function getWorkspaceIconUrl(
  workspaceId: string,
  iconKey: string | null | undefined,
  size: 256 | 64
): string | undefined {
  if (!iconKey) return undefined

  const match = iconKey.match(/^avatars\/([^/]+)\/workspace\/(\d+)$/)
  if (!match) {
    console.error(`Malformed iconKey: "${iconKey}" (expected avatars/{workspaceId}/workspace/{timestamp})`)
    return undefined
  }

  const [, embeddedWorkspaceId, timestamp] = match
  if (embeddedWorkspaceId !== workspaceId) {
    console.error(`iconKey workspaceId mismatch: key has "${embeddedWorkspaceId}" but received "${workspaceId}"`)
    return undefined
  }

  return `/api/workspaces/${workspaceId}/icon/${timestamp}.${size}.webp`
}

export function workspaceIconTileFor(displaySize: number): 256 | 64 {
  return displaySize <= 32 ? 64 : 256
}

export function getCustomEmojiUrl(workspaceId: string, emojiId: string): string {
  return `/api/workspaces/${workspaceId}/emojis/custom/${emojiId}.webp`
}

const VARIATION_SELECTOR_16 = 0xfe0f

export function emojiArtStem(glyph: string): string {
  return Array.from(glyph, (char) => char.codePointAt(0)!)
    .filter((codePoint) => codePoint !== VARIATION_SELECTOR_16)
    .map((codePoint) => codePoint.toString(16).padStart(4, "0"))
    .join("_")
}

const AVATAR_BASE_PATH_PATTERNS = {
  bots: /^avatars\/([^/]+)\/bots\/([^/]+)\/([^/]+)$/,
  personas: /^avatars\/([^/]+)\/personas\/([^/]+)\/([^/]+)$/,
} as const

function getPrefixedAvatarUrl(
  kind: "bots" | "personas",
  workspaceId: string,
  avatarUrl: string | null | undefined,
  size: 256 | 64
): string | undefined {
  if (!avatarUrl) return undefined

  const match = avatarUrl.match(AVATAR_BASE_PATH_PATTERNS[kind])
  if (!match) {
    console.error(
      `Malformed ${kind} avatarUrl: "${avatarUrl}" (expected avatars/{workspaceId}/${kind}/{id}/{timestamp})`
    )
    return undefined
  }

  const [, embeddedWorkspaceId, subjectId, timestamp] = match
  if (embeddedWorkspaceId !== workspaceId) {
    console.error(
      `${kind} avatarUrl workspaceId mismatch: key has "${embeddedWorkspaceId}" but received "${workspaceId}"`
    )
    return undefined
  }

  return `/api/workspaces/${workspaceId}/${kind}/${subjectId}/avatar/${timestamp}.${size}.webp`
}

export function getBotAvatarUrl(
  workspaceId: string,
  avatarUrl: string | null | undefined,
  size: 256 | 64
): string | undefined {
  return getPrefixedAvatarUrl("bots", workspaceId, avatarUrl, size)
}

export function getPersonaAvatarUrl(
  workspaceId: string,
  avatarUrl: string | null | undefined,
  size: 256 | 64
): string | undefined {
  return getPrefixedAvatarUrl("personas", workspaceId, avatarUrl, size)
}

export type WorkspaceInvitationKind = "email" | "link"

export interface WorkspaceInvitation {
  id: string
  workspaceId: string
  kind: WorkspaceInvitationKind
  email: string | null
  role: WorkspaceRoleSlug
  invitedBy: string
  status: InvitationStatus
  note: string | null
  createdAt: string
  expiresAt: string | null
  acceptedAt: string | null
  maxUses: number | null
  useCount: number
}

export interface Stream {
  id: string
  workspaceId: string
  type: StreamType
  displayName: string | null
  displayNameSource?: TitleSource | null
  displayNameRevision?: number
  displayNameUpdatedByUserId?: string | null
  slug: string | null
  description: string | null
  descriptionJson?: ThreaDocument | null
  visibility: Visibility
  parentStreamId: string | null
  parentAnchorId?: string | null
  rootStreamId: string | null
  replyCount?: number
  lastReplyAt?: string | null
  messageCount?: number
  messageCountRevision?: number
  companionMode: CompanionMode
  companionPersonaId: string | null
  memoryMode?: MemoryMode
  purpose?: StreamPurpose | null
  originWorkspaceId?: string | null
  disconnectedAt?: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
  archivedAt: string | null
  e2eEnabled?: boolean
  e2eOwnerKeyId?: string | null
  e2eActors?: E2eActor[]
  sealedNameCiphertext?: string | null
  sealedNameEnvelope?: unknown | null
  agentBotId?: string | null
  agentModel?: string | null
}

export interface E2eActor {
  kind: E2eActorKind
  actorId: string
  keyId?: string | null
}

export interface LastMessagePreview {
  authorId: string
  authorType: AuthorType
  content: string
  createdAt: string
}

export interface StreamWithPreview extends Stream {
  lastMessagePreview: LastMessagePreview | null
}

export interface StreamDirectoryStats {
  streamId: string
  memberCount: number
  recentMemberIds: string[]
  activity: number[]
}

export interface StreamViewerState {
  readOnly: boolean
  readOnlyReason: StreamReadOnlyReason | null
}

export type ViewerStream = Stream & StreamViewerState
export type ViewerStreamWithPreview = StreamWithPreview & StreamViewerState

export interface StreamActiveActor {
  id: string
  workspaceId: string
  rootStreamId: string
  actorType: "persona" | "bot"
  actorId: string
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface BotRuntimeInstance {
  id: string
  workspaceId: string
  botId: string
  runtimeKind: BotRuntimeKind
  instanceId: string
  displayName: string | null
  status: BotRuntimeStatus
  acceptingInvocations: boolean
  capabilities: Record<string, unknown>
  statusText: string | null
  lastSeenAt: string
  createdAt: string
  updatedAt: string
}

export interface BotRuntimeSessionLink {
  id: string
  workspaceId: string
  botId: string
  runtimeKind: BotRuntimeKind
  instanceId: string
  runtimeSessionId: string
  rootStreamId: string
  activeStreamId: string
  status: BotRuntimeSessionLinkStatus
  linkedBy: string
  metadata: Record<string, unknown>
  lastSeenAt: string | null
  createdAt: string
  updatedAt: string
}

interface BotInvocationBase {
  id: string
  workspaceId: string
  rootStreamId: string
  activeStreamId: string
  responseStreamId: string
  actorType: "bot"
  actorId: string
  requiredCapability: BotInvocationCapability
  promptMarkdown: string
  authorUserId: string
  mentionedActorSlugs: string[]
  status: BotInvocationStatus
  targetInstanceId: string | null
  targetRuntimeSessionId: string | null
  claimedByInstanceId: string | null
  claimedRuntimeSessionId: string | null
  claimedRuntimeSessionClaimToken: string | null
  claimToken: string | null
  claimExpiresAt: string | null
  attempts: number
  errorMessage: string | null
  metadata: Record<string, unknown>
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export type BotInvocation = BotInvocationBase &
  (
    | { trigger: Exclude<BotInvocationTrigger, "runtime-origin">; sourceMessageId: string }
    | { trigger: "runtime-origin"; sourceMessageId: null }
  )

export interface StreamMember {
  streamId: string
  memberId: string
  notificationLevel: NotificationLevel | null
  joinedAt: string
}

export interface BotOutputManifest {
  reply: boolean
  trace: boolean
  sources: boolean
}

export interface BotRuntimeManifest {
  output: BotOutputManifest
  input?: { updates: BotInputUpdateMode }
}

export type InvocationInputUpdateWire =
  | {
      delivery: "plaintext"
      sourceRevision: number
      promptMarkdown: string
      mentionedActorSlugs: string[]
    }
  | {
      delivery: "sealed"
      sourceRevision: number
      prompt: EnclaveSealedMessage
      wraps: EnclaveSskWrap[]
      reply: { keyGeneration: number; senderId: string }
    }

export type InvocationControlState =
  | { status: "active"; claimExpiresAt: string; sourceRevision: number; update?: InvocationInputUpdateWire }
  | { status: "cancelled"; claimExpiresAt: null; sourceRevision: number; reason: BotInvocationCancellationReason }

export interface Label {
  id: string
  workspaceId: string
  creatorActorType: LabelActorType
  creatorUserId: string
  name: string
  slug: string
  color: string
  emoji: string | null
  description: string | null
  createdAt: string
  updatedAt: string
  archivedAt: string | null
}

export interface LabelAssignment {
  labelId: string
  resourceType: LabelableResourceType
  resourceId: string
  actorType: LabelActorType
  userId: string
  workspaceId: string
  assignedAt: string
}

export interface LabelActor {
  type: LabelActorType
  id: string
}

export interface ThreadSummary {
  lastReplyAt: string
  participants: Array<{ id: string; type: AuthorType }>
  latestReply: {
    messageId: string
    actorId: string
    actorType: AuthorType
    contentMarkdown: string
  }
  archivedAt?: string | null
}

export interface Message {
  id: string
  streamId: string
  sequence: string
  authorId: string
  authorType: AuthorType
  contentJson: ThreaDocument
  contentMarkdown: string
  replyCount: number
  threadSummary?: ThreadSummary
  sentVia: string | null
  conversationIntent: ConversationIntent | null
  reactions: Record<string, string[]>
  metadata: Record<string, string>
  revision: number
  editedAt: string | null
  deletedAt: string | null
  createdAt: string
  ciphertext?: string | null
  envelope?: unknown | null
  e2eVersion?: number | null
}

export interface MessageVersion {
  id: string
  messageId: string
  versionNumber: number
  contentJson: ThreaDocument
  contentMarkdown: string
  editedBy: string
  createdAt: string
}

export interface StreamEvent {
  id: string
  streamId: string
  sequence: string
  broadcastSequence?: string | null
  eventType: EventType
  payload: unknown
  actorId: string | null
  actorType: AuthorType | null
  createdAt: string
}

export interface Persona {
  id: string
  workspaceId: string | null
  slug: string
  name: string
  description: string | null
  avatarEmoji: string | null
  avatarUrl: string | null
  systemPrompt: string | null
  model: string
  temperature: number | null
  maxTokens: number | null
  enabledTools: string[] | null
  managedBy: PersonaManagedBy
  ownerUserId: string | null
  status: PersonaStatus
  createdAt: string
  updatedAt: string
}

interface BotBase {
  id: string
  workspaceId: string
  traits: BotTrait[]
  slug: string | null
  name: string
  description: string | null
  avatarEmoji: string | null
  avatarUrl: string | null
  archivedAt: string | null
  createdAt: string
  updatedAt: string
}

export type Bot =
  | (BotBase & { type: "shared"; ownerUserId: null; readsAsOwner: false })
  | (BotBase & { type: "personal"; ownerUserId: string; readsAsOwner: boolean })

export interface ActorCopy {
  id: string
  workspaceId: string
  originWorkspaceId: string
  name: string
  avatarEmoji: string | null
}

export interface Attachment {
  id: string
  workspaceId: string
  streamId: string | null
  messageId: string | null
  uploadedBy: string | null
  filename: string
  mimeType: string
  sizeBytes: number
  storageProvider: StorageProvider
  processingStatus: ProcessingStatus
  safetyStatus: AttachmentSafetyStatus
  e2eOnly: boolean
  createdAt: string
}

export interface AttachmentSummary {
  id: string
  filename: string
  mimeType: string
  sizeBytes: number
  safetyStatus?: AttachmentSafetyStatus
  uploadStatus?: AttachmentUploadStatus
  processingStatus?: ProcessingStatus
  width?: number
  height?: number
  audio?: AttachmentAudioSummary
}

export interface AttachmentAudioSummary {
  status: ProcessingStatus
  durationMs?: number
  waveform?: string
  normalized?: true
}

export type VideoStoryboard =
  | { status: typeof VideoStoryboardStatuses.PENDING }
  | { status: typeof VideoStoryboardStatuses.UNAVAILABLE }
  | {
      status: typeof VideoStoryboardStatuses.READY
      columns: number
      rows: number
      tileWidth: number
      tileHeight: number
      tileCount: number
      intervalMs: number
    }

export interface SourceItem {
  type?: SourceType
  title: string
  url: string
  snippet?: string
}

export interface Conversation {
  id: string
  streamId: string
  workspaceId: string
  messageIds: string[]
  participantIds: string[]
  secondaryMessageIds: string[]
  topicSummary: string | null
  topicSummarySource?: TitleSource | null
  topicSummaryRevision?: number
  topicSummaryUpdatedByUserId?: string | null
  summary: string | null
  completenessScore: number
  confidence: number
  status: ConversationStatus
  parentConversationId: string | null
  lastActivityAt: string
  createdAt: string
  updatedAt: string
}

export interface ConversationWithStaleness extends Conversation {
  temporalStaleness: number
  effectiveCompleteness: number
}

export interface StreamConversation extends ConversationWithStaleness {
  settlingMessageIds: string[]
}

export type ConversationMapConversation = Pick<
  Conversation,
  "id" | "streamId" | "topicSummary" | "status" | "createdAt" | "lastActivityAt"
> & {
  topicSummaryRevision: number
  messageCount: number
}

export interface ConversationMapDay {
  day: string
  conversationId: string
  count: number
  firstMessageId: string
}

export interface StreamConversationMap {
  conversations: ConversationMapConversation[]
  days: ConversationMapDay[]
}

export interface BoardPostMessage {
  id: string
  streamId: string
  authorId: string
  authorType: AuthorType
  contentMarkdown: string
  reactions: Record<string, string[]>
  attachments: AttachmentSummary[]
  linkPreviews: LinkPreviewSummary[]
  memoEmbeds?: MemoEmbedSummary[]
  createdAt: string
  editedAt: string | null
  deletedAt?: string | null
}

export type LabeledMessage = BoardPostMessage

export interface BoardPost {
  conversation: ConversationWithStaleness
  openingMessage: BoardPostMessage | null
  recentMessages: BoardPostMessage[]
  totalReplies: number
  streamIds: string[]
  settlingMessageIds: string[]
  isMine: boolean
  rootStreamId?: string
  rootStreamType?: BoardScopeStreamType
  rootArchived?: boolean
}

export interface BoardView {
  id: string
  name: string
  baseLens: BoardLens
  scopeStreamIds: string[]
  scopeStreamTypes: BoardScopeStreamType[]
  scopeLabelIds: string[]
  excludeStreamIds: string[]
  excludeStreamTypes: BoardScopeStreamType[]
  excludeLabelIds: string[]
  sortOrder: number
}

export interface Memo {
  id: string
  workspaceId: string
  memoType: MemoType
  sourceMessageId: string | null
  sourceConversationId: string | null
  title: string
  abstract: string
  keyPoints: string[]
  sourceMessageIds: string[]
  participantIds: string[]
  knowledgeType: KnowledgeType
  tags: string[]
  parentMemoId: string | null
  status: MemoStatus
  version: number
  revisionReason: string | null
  authoredByKind: AuthoredByKind
  sourceSessionId: string | null
  scope: MemoScope
  scopeUserId: string | null
  originWorkspaceId: string | null
  ownerUserId: string | null
  dueAt: string | null
  createdAt: string
  updatedAt: string
  archivedAt: string | null
  earliestSourceAt: string | null
  latestSourceAt: string | null
}

export interface PendingMemoItem {
  id: string
  workspaceId: string
  streamId: string
  itemType: PendingItemType
  itemId: string
  queuedAt: string
  processedAt: string | null
}

export interface MemoStreamState {
  workspaceId: string
  streamId: string
  lastProcessedAt: string | null
  lastActivityAt: string
}

export interface ChartData {
  chartType: string
  title: string | null
  axes: { x: string | null; y: string | null } | null
  dataPoints: Array<{ label: string; value: string | number }> | null
  trends: string[] | null
}

export interface TableData {
  headers: string[]
  rows: string[][]
  summary: string | null
}

export interface DiagramData {
  diagramType: string
  nodes: Array<{ id: string; label: string }> | null
  connections: Array<{ from: string; to: string; label: string | null }> | null
  description: string | null
}

export interface PdfSection {
  startPage: number
  endPage: number
  title: string
}

export interface PdfMetadata {
  totalPages: number
  sizeTier: PdfSizeTier
  sections: PdfSection[]
}

export interface TextSection {
  type: "heading" | "key" | "rows" | "lines"
  path: string
  title: string
  startLine: number
  endLine: number
}

export interface MarkdownStructure {
  toc: string[]
  hasCodeBlocks: boolean
  hasTables: boolean
}

export interface JsonStructure {
  rootType: "object" | "array" | "primitive"
  topLevelKeys: string[] | null
  arrayLength: number | null
  schemaDescription: string | null
}

export interface CsvStructure {
  headers: string[]
  rowCount: number
  sampleRows: string[][]
}

export interface CodeStructure {
  language: string
  exports: string[] | null
  imports: string[] | null
}

export interface TextMetadata {
  format: TextFormat
  sizeTier: TextSizeTier
  injectionStrategy: InjectionStrategy
  totalLines: number
  totalBytes: number
  encoding: string
  sections: TextSection[]
  structure: MarkdownStructure | JsonStructure | CsvStructure | CodeStructure | null
}

export interface WordMetadata {
  format: "docx" | "doc"
  sizeTier: TextSizeTier
  injectionStrategy: InjectionStrategy
  pageCount: number | null
  wordCount: number
  characterCount: number
  author: string | null
  createdAt: string | null
  modifiedAt: string | null
  embeddedImageCount: number
  sections: TextSection[]
}

export interface ExcelSheetInfo {
  name: string
  rows: number
  columns: number
  headers: string[]
  columnTypes: string[]
  sampleRows: string[][]
}

export interface ExcelChartInfo {
  sheetName: string
  type: string | null
  title: string | null
  description: string
}

export interface ExcelMetadata {
  format: "xlsx" | "xls"
  sizeTier: TextSizeTier
  injectionStrategy: InjectionStrategy
  totalSheets: number
  totalRows: number
  totalCells: number
  author: string | null
  createdAt: string | null
  modifiedAt: string | null
  sheets: ExcelSheetInfo[]
  charts: ExcelChartInfo[]
}

export interface AttachmentExtraction {
  id: string
  attachmentId: string
  workspaceId: string
  contentType: ExtractionContentType
  summary: string
  fullText: string | null
  structuredData: ChartData | TableData | DiagramData | null
  sourceType: ExtractionSourceType
  pdfMetadata: PdfMetadata | null
  textMetadata: TextMetadata | null
  wordMetadata: WordMetadata | null
  excelMetadata: ExcelMetadata | null
  createdAt: string
  updatedAt: string
}

export interface LinkPreview {
  id: string
  workspaceId: string
  url: string
  normalizedUrl: string
  title: string | null
  description: string | null
  imageUrl: string | null
  faviconUrl: string | null
  siteName: string | null
  contentType: LinkPreviewContentType
  status: LinkPreviewStatus
  previewType?: GitHubPreviewType | LinearPreviewType | VideoPreviewType | null
  previewData?: GitHubPreview | LinearPreview | VideoPreview | null
  fetchedAt: string | null
  expiresAt?: string | null
  createdAt: string
}

export interface MemoEmbedSummary {
  memoId: string
  title: string
  knowledgeType: KnowledgeType
  memoType: MemoType
  tags: string[]
  updatedAt: string
  version?: number
}

export interface LinkPreviewSummary {
  id: string
  url: string
  title: string | null
  description: string | null
  imageUrl: string | null
  faviconUrl: string | null
  siteName: string | null
  contentType: LinkPreviewContentType
  previewType?: GitHubPreviewType | LinearPreviewType | VideoPreviewType | null
  previewData?: GitHubPreview | LinearPreview | VideoPreview | null
  position: number
  inAppData?: InAppLinkPreviewData
}

export interface WorkspaceIntegration {
  id: string
  workspaceId: string
  provider: WorkspaceIntegrationProvider
  status: WorkspaceIntegrationStatus
  installedBy: string
  createdAt: string
  updatedAt: string
}

export interface WorkspaceIntegrationRateLimit {
  remaining: number | null
  resetAt: string | null
}

export interface GitHubInstalledRepository {
  fullName: string
  private: boolean
}

export interface GitHubWorkspaceIntegration extends WorkspaceIntegration {
  provider: "github"
  accountLogin: string | null
  installationId: string | null
  accountType: "Organization" | "User" | null
  repositorySelection: "all" | "selected" | null
  configurationUrl: string | null
  permissions: Record<string, string>
  repositories: GitHubInstalledRepository[]
  rateLimit: WorkspaceIntegrationRateLimit
}

export interface LinearAuthorizedUser {
  id: string
  name: string
  email: string | null
}

export interface LinearRateLimit {
  requestsRemaining: number | null
  requestsResetAt: string | null
  complexityRemaining: number | null
  complexityResetAt: string | null
}

export interface LinearWorkspaceIntegration extends WorkspaceIntegration {
  provider: "linear"
  organizationId: string | null
  organizationName: string | null
  organizationUrlKey: string | null
  authorizedUser: LinearAuthorizedUser | null
  scope: string | null
  rateLimit: LinearRateLimit
}

export interface GitHubPreviewActor {
  login: string
  avatarUrl: string | null
}

export interface GitHubPreviewRepository {
  owner: string
  name: string
  fullName: string
  private: boolean
}

export interface GitHubReviewStatusSummary {
  approvals: number
  changesRequested: number
  comments: number
  pendingReviewers: number
}

export interface GitHubPrPreviewData {
  title: string
  number: number
  state: "open" | "closed" | "merged"
  author: GitHubPreviewActor | null
  baseBranch: string
  headBranch: string
  additions: number
  deletions: number
  reviewStatusSummary: GitHubReviewStatusSummary
  createdAt: string
  updatedAt: string
}

export interface GitHubIssueLabel {
  name: string
  color: string
  description: string | null
}

export interface GitHubIssuePreviewData {
  title: string
  number: number
  state: "open" | "closed"
  author: GitHubPreviewActor | null
  labels: GitHubIssueLabel[]
  assignees: GitHubPreviewActor[]
  commentCount: number
  createdAt: string
  updatedAt: string
}

export interface GitHubCommitPreviewData {
  message: string
  shortSha: string
  author: GitHubPreviewActor | null
  committedAt: string | null
  filesChanged: number
  additions: number
  deletions: number
}

export interface GitHubSnippetLine {
  number: number
  text: string
}

export interface GitHubFilePreviewData {
  path: string
  language: string | null
  ref: string
  renderMode?: "snippet" | "markdown"
  markdownContent?: string | null
  lines: GitHubSnippetLine[]
  startLine: number
  endLine: number
  truncated: boolean
}

export interface GitHubDiffLine {
  type: "context" | "add" | "delete"
  oldNumber: number | null
  newNumber: number | null
  text: string
  selected: boolean
}

export interface GitHubDiffPreviewData {
  path: string
  previousPath: string | null
  language: string | null
  changeType: "added" | "removed" | "modified" | "renamed"
  pullRequest: {
    title: string
    number: number
    state: "open" | "closed" | "merged"
  }
  anchorSide: "left" | "right" | null
  anchorStartLine: number | null
  anchorEndLine: number | null
  additions: number
  deletions: number
  lines: GitHubDiffLine[]
  truncated: boolean
}

export interface GitHubCommentParent {
  kind: "pull_request" | "issue"
  title: string
  number: number
}

export interface GitHubCommentPreviewData {
  body: string
  truncated: boolean
  author: GitHubPreviewActor | null
  createdAt: string
  parent: GitHubCommentParent
}

export interface GitHubPreview {
  type: GitHubPreviewType
  url: string
  repository: GitHubPreviewRepository
  data:
    | GitHubPrPreviewData
    | GitHubIssuePreviewData
    | GitHubCommitPreviewData
    | GitHubFilePreviewData
    | GitHubDiffPreviewData
    | GitHubCommentPreviewData
  fetchedAt: string
}

export interface VideoPreview {
  type: VideoPreviewType
  url: string
  provider: VideoPreviewProvider
  videoId: string
  embedUrl: string
  posterUrl: string | null
  aspectRatio: number
  title: string | null
  authorName: string | null
  fetchedAt: string
}

export interface LinearActor {
  id: string
  name: string
  displayName: string
  avatarUrl: string | null
}

export interface LinearTeam {
  key: string
  name: string
}

export interface LinearIssueState {
  name: string
  type: string
  color: string
}

export interface LinearIssueLabel {
  name: string
  color: string
}

export interface LinearOrganizationSummary {
  id: string
  urlKey: string
  name: string
}

export interface LinearIssuePreviewData {
  identifier: string
  title: string
  summary: string | null
  state: LinearIssueState
  priority: { label: string; value: number } | null
  team: LinearTeam
  assignee: LinearActor | null
  labels: LinearIssueLabel[]
  estimate: number | null
  dueDate: string | null
  projectName: string | null
  createdAt: string
  updatedAt: string
}

export interface LinearCommentParent {
  identifier: string
  title: string
  state: LinearIssueState
  team: LinearTeam
}

export interface LinearCommentPreviewData {
  body: string
  truncated: boolean
  author: LinearActor | null
  createdAt: string
  parent: LinearCommentParent
}

export interface LinearProjectPreviewData {
  name: string
  description: string | null
  status: string
  progress: number
  lead: LinearActor | null
  initiativeName: string | null
  targetDate: string | null
  startDate: string | null
}

export interface LinearDocumentPreviewData {
  title: string
  summary: string | null
  updatedBy: LinearActor | null
  createdAt: string
  updatedAt: string
  parentProject: { id: string; name: string } | null
}

export interface LinearPreview {
  type: LinearPreviewType
  url: string
  organization: LinearOrganizationSummary
  data: LinearIssuePreviewData | LinearCommentPreviewData | LinearProjectPreviewData | LinearDocumentPreviewData
  fetchedAt: string
}

export type InAppLinkAccessTier = "full" | "private" | "cross_workspace"

export interface MessageLinkPreviewData {
  kind: "message"
  accessTier: InAppLinkAccessTier
  authorName?: string
  authorAvatarUrl?: string
  contentPreview?: string
  streamName?: string
  streamType?: StreamType
  recipientName?: string
  authorId?: string
  authorType?: AuthorType
  deleted?: boolean
}

export interface StreamLinkPreviewData {
  kind: "stream"
  accessTier: InAppLinkAccessTier
  streamName?: string
  streamType?: StreamType
  visibility?: Visibility
  description?: string
}

export interface MemoLinkPreviewData {
  kind: "memo"
  accessTier: InAppLinkAccessTier
  title?: string
  abstract?: string
  knowledgeType?: KnowledgeType
  sourceStreamName?: string
}

export interface ConversationLinkPreviewData {
  kind: "conversation"
  accessTier: InAppLinkAccessTier
  streamId?: string
  topicSummary?: string
  summary?: string
  status?: ConversationStatus
  messageCount?: number
  participantIds?: string[]
  streamName?: string
  streamType?: StreamType
}

export interface DelegationLinkPreviewData {
  kind: "delegation"
  accessTier: InAppLinkAccessTier
  delegationId?: string
  title?: string
  status?: DelegationStatus
  claimedByLabel?: string | null
  streamId?: string
  streamType?: StreamType
  createdEventId?: string | null
}

export type InAppLinkPreviewData =
  | MessageLinkPreviewData
  | StreamLinkPreviewData
  | MemoLinkPreviewData
  | ConversationLinkPreviewData
  | DelegationLinkPreviewData
