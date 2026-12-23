import Dexie, { type EntityTable, type PromiseExtended, type Table, type Transaction } from "dexie"
import type {
  Activity,
  AuthorType,
  BoardPost,
  BoardPostMessage,
  BotSessionStarter,
  CommandArgumentSuggestion,
  CommandKind,
  CommandScope,
  CompanionMode,
  ConnectedWorkspace,
  ConversationDirective,
  E2eActor,
  EmojiPack,
  EventType,
  FeatureFlagLayers,
  JSONContent,
  NotificationLevel,
  PersonaManagedBy,
  PersonaStatus,
  SidebarConfig,
  Slot,
  StreamContextBagPayload,
  StreamContextItem,
  StreamConnection,
  StreamConversation,
  StreamPurpose,
  StreamType,
  ThreaDocument,
  TitleSource,
  ToolPrivacyCategory,
  ToolPrivacyPolicy,
  Visibility,
  WorkspacePermissionSlug,
  WorkspaceRoleSlug,
  MembershipEnded,
} from "@threahq/types"
import type { KdfParams } from "@/lib/crypto/passphrase"
import type { DraftContextRef } from "@/lib/context-bag/types"
import { transactionMiddleware } from "./transaction-middleware"
import { createSqliteMirrorMiddleware } from "./sqlite-mirror/middleware"
import type { SqliteMirror } from "./sqlite-mirror/client"
import { SQLITE_INCARNATION_STORE, sqliteMarksSchema } from "./sqlite-mirror/marks"
import { isMirroredStore } from "./sqlite-mirror/stores"

const WORKSPACE_USERS_STORE = "workspaceUsersByWorkspace"
const PERSONAS_STORE = "personasByWorkspace"
const STREAMS_STORE = "streamsByWorkspace"
const SLOTS_STORE = "slotsByWorkspace"
const BOARD_MUTED_STREAMS_STORE = "boardMutedStreamsByWorkspace"
const EVENTS_STORE = "eventsByWorkspace"
const CONVERSATIONS_STORE = "conversationsByWorkspace"
const CONVERSATION_MESSAGES_STORE = "conversationMessagesByWorkspace"
const BOARD_HIDDEN_CONVERSATIONS_STORE = "boardHiddenConversationsByWorkspace"
const STREAM_CONTEXT_ITEMS_STORE = "streamContextItemsByWorkspace"
const COMPOSER_LOADED_STORE = "composerLoadedByWorkspace"
const COMPOSER_TARGET_STORE = "composerTargetByWorkspace"
const LEGACY_WORKSPACE_USERS_STORE = "workspaceMembers"

export interface CachedWorkspace {
  id: string
  name: string
  slug: string
  region?: string
  iconKey?: string | null
  createdAt: string
  updatedAt: string
  _cachedAt: number
}

export interface CachedWorkspaceUser {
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
  _cachedAt: number
}

export interface CachedStream {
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
  parentMessageId?: string | null
  rootStreamId: string | null
  replyCount?: number
  messageCount?: number
  messageCountRevision?: number
  lastReplyAt?: string | null
  companionMode: "off" | "on"
  companionPersonaId: string | null
  agentBotId?: string | null
  agentModel?: string | null
  memoryMode?: "auto" | "off"
  purpose?: StreamPurpose | null
  originWorkspaceId?: string | null
  disconnectedAt?: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
  archivedAt: string | null
  lastMessagePreview?: { authorId: string; authorType: AuthorType; content: string; createdAt: string } | null
  notificationLevel?: string | null
  contextBag?: StreamContextBagPayload
  connectedWorkspaceIds?: string[]
  e2eEnabled?: boolean
  e2eOwnerKeyId?: string | null
  e2eActors?: E2eActor[]
  sealedNameCiphertext?: string | null
  sealedNameEnvelope?: unknown | null
  _cachedAt: number
}

export interface CachedStreamMembership {
  id: string
  workspaceId: string
  streamId: string
  memberId: string
  notificationLevel: NotificationLevel | null
  joinedAt: string
  _cachedAt: number
}

export interface CachedDmPeer {
  id: string
  workspaceId: string
  userId: string
  streamId: string
  _cachedAt: number
}

export interface CachedStreamReadState {
  id: string
  workspaceId: string
  streamId: string
  lastReadEventId: string | null
  lastReadSequence: string | null
  lastReadAt: string | null
  _cachedAt: number
}

export interface CachedEvent {
  id: string
  workspaceId: string
  streamId: string
  sequence: string
  _sequenceNum: number
  broadcastSequence?: string | null
  eventType: EventType
  payload: unknown
  actorId: string | null
  actorType: AuthorType | null
  createdAt: string
  _clientId?: string
  _status?: "pending" | "sent" | "failed" | "editing"
  _sentAt?: number
  _anchorSequenceNum?: number
  _preEditStatus?: "pending" | "failed"
  _cachedAt: number
  _patchedAt?: number
}

export function sequenceToNum(sequence: string): number {
  return Number(sequence)
}

export function generateLocalDraftId(): string {
  const timestamp = Date.now().toString(36)
  const random = Math.random().toString(36).substring(2, 10)
  return `draft_${timestamp}${random}`
}

export interface CachedBot {
  id: string
  workspaceId: string
  type: "shared" | "personal"
  ownerUserId: string | null
  traits: string[]
  slug: string | null
  name: string
  description: string | null
  avatarEmoji: string | null
  avatarUrl: string | null
  archivedAt: string | null
  createdAt: string
  updatedAt: string
  _cachedAt: number
}

export interface CachedPersona {
  id: string
  workspaceId: string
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
  _cachedAt: number
}

export interface CachedActorCopy {
  id: string
  workspaceId: string
  originWorkspaceId: string
  name: string
  avatarEmoji: string | null
  _cachedAt: number
}

export interface PendingStreamCreation {
  type: StreamType
  displayName?: string
  companionMode?: CompanionMode
  companionPersonaId?: string
  agentBotId?: string
  agentModel?: string
  parentStreamId?: string
  parentAnchorId?: string
  parentMessageId?: string
  allowedToolCategories?: ToolPrivacyPolicy
}

export interface PendingMessage {
  clientId: string
  workspaceId: string
  streamId: string
  content: string
  contentFormat: "markdown" | "plaintext"
  contentJson?: JSONContent
  attachmentIds?: string[]
  enqueue?: true
  createdAt: number
  retryCount: number
  retryAfter?: number
  status?: "editing" | "blocked-privacy"
  terminalFailure?: boolean
  preEditStatus?: "pending" | "failed"
  confirmedPrivacyWarning?: boolean
  streamCreation?: PendingStreamCreation
  conversation?: ConversationDirective
  draftId?: string
  promotedStreamId?: string
  ciphertext?: string
  envelope?: unknown
  e2eVersion?: number
}

export interface UploadFileFingerprint {
  sizeBytes: number
  lastModified: number
  headSha256: string
}

export interface CachedUploadJob {
  attachmentId: string
  workspaceId: string
  filename: string
  mimeType: string
  sizeBytes: number
  e2e: boolean
  blob?: Blob
  multipart?: { partSizeBytes: number; partCount: number }
  fingerprint?: UploadFileFingerprint
  handle?: FileSystemFileHandle
  status: "pending" | "failed"
  error?: string
  retryable?: boolean
  createdAt: number
}

export interface PendingOperation {
  id: string
  workspaceId: string
  type:
    | "edit_message"
    | "delete_message"
    | "add_reaction"
    | "remove_reaction"
    | "schedule_message"
    | "update_scheduled_message"
    | "cancel_scheduled_message"
    | "send_scheduled_now"
    | "dispatch_command"
    | "doc_update"
    | "upsert_draft"
    | "resolve_draft"
    | "delete_draft"
  payload: Record<string, unknown>
  createdAt: number
  retryCount: number
  retryAfter?: number
  startedAt?: number
  blockedOnPrivacy?: true
}

export interface SyncCursor {
  key: string
  cursor: string
  updatedAt: number
}

export interface DraftScratchpad {
  id: string
  workspaceId: string
  displayName: string | null
  companionMode: "off" | "on"
  allowedToolCategories?: ToolPrivacyPolicy
  companionPersonaId?: string
  agentBotId?: string
  agentModel?: string
  createdAt: number
}

export interface DraftAttachment {
  id: string
  filename: string
  mimeType: string
  sizeBytes: number
}

export interface CachedDraft {
  id: string
  workspaceId: string
  scope: string
  contentJson: JSONContent
  attachments: DraftAttachment[]
  contextRefs?: DraftContextRef[]
  clientUpdatedAt: number
  stashedAt?: number | null
  attachmentIds?: string[]
  baseVersion?: number
  ciphertext?: string
  envelope?: unknown
  e2eVersion?: number
}

export interface ComposerLoaded {
  scope: string
  workspaceId: string
  draftId: string | null
}

export interface ComposerTarget {
  host: string
  workspaceId: string
  scope: string
}

export interface CachedUnreadState {
  id: string
  workspaceId: string
  unreadCounts: Record<string, number>
  mentionCounts: Record<string, number>
  activityCounts: Record<string, number>
  unreadActivityCount: number
  unreadActivities?: Activity[]
  latestOrdinals?: Record<string, number>
  readMessageIds?: Record<string, string[]>
  inboxHeldStreamIds?: string[]
  inboxArrivedAt?: Record<string, string>
  mutedStreamIds: string[]
  counterTouchedAt?: Record<string, number>
  mutedTouchedAt?: Record<string, number>
  _cachedAt: number
}

export interface CachedUserPreferences {
  id: string
  workspaceId: string
  userId: string
  theme: string
  sendMode: string
  [key: string]: unknown
  _cachedAt: number
}

export interface CachedSidebarConfig {
  id: string
  workspaceId: string
  config: SidebarConfig
  _cachedAt: number
}

export interface CachedMarkdownBlockCollapse {
  id: string
  messageId: string
  kind: "code" | "blockquote" | "quote-reply" | "description" | "message" | "board-card" | "run" | "agent-runs"
  collapsed: boolean
  memberIds?: string[]
  updatedAt: number
}

export interface CachedLinkPreviewCollapse {
  id: string
  messageId: string
  previewId: string
  expanded: boolean
  updatedAt: number
}

export interface CachedSavedMessage {
  id: string
  workspaceId: string
  userId: string
  messageId: string | null
  streamId: string | null
  conversationId: string | null
  status: string
  title: string | null
  note: string | null
  remindAt: string | null
  reminderSentAt: string | null
  savedAt: string
  statusChangedAt: string
  message: {
    authorId: string
    authorType: string
    contentJson: unknown
    contentMarkdown: string
    createdAt: string
    editedAt: string | null
    streamName: string | null
  } | null
  unavailableReason: "deleted" | "access_lost" | null
  _savedAtMs: number
  _statusChangedAtMs: number
  _reminderFiredAtMs: number
  _cachedAt: number
}

export interface CachedScheduledMessage {
  id: string
  workspaceId: string
  userId: string
  streamId: string
  parentMessageId: string | null
  contentJson: unknown
  contentMarkdown: string
  attachmentIds: string[]
  metadata: Record<string, string> | null
  scheduledFor: string
  status: string
  sentMessageId: string | null
  lastError: string | null
  editActiveUntil: string | null
  clientMessageId: string | null
  version: number
  createdAt: string
  updatedAt: string
  statusChangedAt: string
  _localOnly?: boolean
  _scheduledForMs: number
  _statusChangedAtMs: number
  _cachedAt: number
}

export interface CachedE2eKey {
  id: string
  workspaceId: string
  userId: string
  keyId: string
  publicKey: string
  encryptedPrivateBundle: string
  kdfSalt: string
  kdfParams: KdfParams
  createdAt: string
  _cachedAt: number
}

export interface CachedLabel {
  id: string
  workspaceId: string
  creatorActorType?: "user" | "bot"
  creatorUserId: string
  name: string
  slug: string
  color: string
  emoji: string | null
  description: string | null
  createdAt: string
  updatedAt: string
  archivedAt: string | null
  _cachedAt: number
}

export interface CachedLabelAssignment {
  id: string
  workspaceId: string
  labelId: string
  resourceType: string
  resourceId: string
  actorType?: "user" | "bot"
  userId: string
  assignedAt: string
  _cachedAt: number
}

export interface CachedE2eDeviceKey {
  id: string
  workspaceId: string
  userId: string
  keyId: string
  publicKey: string
  deviceWrapKey?: CryptoKey
  deviceWrappedPrivate?: string
  pinWrappedPrivate?: string
  pinSalt?: string
  pinKdfParams?: KdfParams
  pinFailedAttempts?: number
  webauthnCredentialId?: string
  webauthnPrfSalt?: string
  webauthnWrappedPrivate?: string
  trustedAt: string
}

type SessionStarterWithoutRecursiveArgs = Omit<BotSessionStarter, "modelSuggestions" | "commands"> & {
  modelSuggestions: Omit<CommandArgumentSuggestion, "args">[]
  commands: CachedWorkspaceMetadata["commands"]
}

export interface CachedWorkspaceMetadata {
  id: string
  workspaceId: string
  emojis: Array<{
    shortcode: string
    emoji: string
    type: string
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
  }>
  emojiWeights: Record<string, number>
  configuredToolCategories?: ToolPrivacyCategory[]
  featureFlags?: FeatureFlagLayers
  onboardingStreamId?: string | null
  otherWorkspaces?: ConnectedWorkspace[]
  sessionStarters?: SessionStarterWithoutRecursiveArgs[]
  sessionOnlyBotIds?: string[]
  viewerPermissions?: WorkspacePermissionSlug[]
  commands: Array<{
    name: string
    description: string
    kind?: CommandKind
    scope?: CommandScope
    clientActionId?: string
    args?: Array<{
      name: string
      required?: boolean
      description?: string
      suggestions?: Array<{ value: string; label?: string; description?: string }>
    }>
  }>
  _cachedAt: number
}

export interface CachedBoardPost extends BoardPost {
  id: string
  workspaceId: string
  _lastActivityMs: number
  _cachedAt: number
  _status?: "pending"
}

export interface CachedStreamConversations {
  workspaceId: string
  streamId: string
  conversations: StreamConversation[]
  _cachedAt: number
}

export interface CachedQueryAnswer {
  workspaceId: string
  key: string
  data: unknown
  _cachedAt: number
}

export interface CachedConversationMessage extends BoardPostMessage {
  messageId: string
  conversationId: string
  workspaceId: string
  _cachedAt: number
}

export interface CachedBoardHiddenConversation {
  id: string
  workspaceId: string
  hiddenAt: number
  _cachedAt: number
}

export interface CachedBoardMutedStream {
  id: string
  workspaceId: string
  _cachedAt: number
}
export interface CachedStreamContextItem extends StreamContextItem {
  workspaceId: string
  rootStreamId: string
  groupRef: string
  _cachedAt: number
  _status?: "pending"
}

export interface CachedSlot {
  workspaceId: string
  streamId: string
  slotKey: string
  value: Slot
  _cachedAt: number
}

export interface CachedStreamConnection extends StreamConnection {
  workspaceId: string
  _cachedAt: number
}

export interface CachedDocState {
  workspaceId: string
  docId: string
  state: Uint8Array
  seq: number
  unsent: Uint8Array | null
  _cachedAt: number
}

export interface CacheOwnership {
  id: typeof CACHE_OWNER_ID
  workosUserId: string
}

export const CACHE_OWNER_ID = "owner"

async function moveRows(tx: Transaction, from: string, to: string): Promise<void> {
  const rows = (await tx.table(from).toArray()).filter(
    (row: { workspaceId?: unknown }) => typeof row.workspaceId === "string" && row.workspaceId !== ""
  )
  if (rows.length > 0) await tx.table(to).bulkPut(rows)
}

export class ThreaDatabase extends Dexie {
  workspaces!: EntityTable<CachedWorkspace, "id">
  workspaceUsers!: Table<CachedWorkspaceUser, [string, string]>
  streams!: Table<CachedStream, [string, string]>
  streamMemberships!: EntityTable<CachedStreamMembership, "id">
  streamReadState!: EntityTable<CachedStreamReadState, "id">
  dmPeers!: EntityTable<CachedDmPeer, "id">
  events!: Table<CachedEvent, [string, string]>
  personas!: Table<CachedPersona, [string, string]>
  bots!: EntityTable<CachedBot, "id">
  actorCopies!: Table<CachedActorCopy, [string, string]>
  pendingMessages!: EntityTable<PendingMessage, "clientId">
  syncCursors!: EntityTable<SyncCursor, "key">
  draftScratchpads!: EntityTable<DraftScratchpad, "id">
  drafts!: EntityTable<CachedDraft, "id">
  composerLoaded!: Table<ComposerLoaded, [string, string]>
  composerTarget!: Table<ComposerTarget, [string, string]>
  unreadState!: EntityTable<CachedUnreadState, "id">
  userPreferences!: EntityTable<CachedUserPreferences, "id">
  workspaceMetadata!: EntityTable<CachedWorkspaceMetadata, "id">
  pendingOperations!: EntityTable<PendingOperation, "id">
  markdownBlockCollapse!: EntityTable<CachedMarkdownBlockCollapse, "id">
  linkPreviewCollapse!: EntityTable<CachedLinkPreviewCollapse, "id">
  savedMessages!: EntityTable<CachedSavedMessage, "id">
  scheduledMessages!: EntityTable<CachedScheduledMessage, "id">
  e2eKeys!: EntityTable<CachedE2eKey, "id">
  labels!: EntityTable<CachedLabel, "id">
  labelAssignments!: EntityTable<CachedLabelAssignment, "id">
  e2eDeviceKeys!: EntityTable<CachedE2eDeviceKey, "id">
  sidebarConfigs!: EntityTable<CachedSidebarConfig, "id">
  conversations!: Table<CachedBoardPost, [string, string]>
  conversationMessages!: Table<CachedConversationMessage, [string, string]>
  boardHiddenConversations!: Table<CachedBoardHiddenConversation, [string, string]>
  boardMutedStreams!: Table<CachedBoardMutedStream, [string, string]>
  uploadJobs!: EntityTable<CachedUploadJob, "attachmentId">
  slots!: Table<CachedSlot, [string, string, string]>
  streamContextItems!: Table<CachedStreamContextItem, [string, string]>
  streamConnections!: Table<CachedStreamConnection, [string, string]>
  docStates!: Table<CachedDocState, [string, string]>
  streamConversations!: Table<CachedStreamConversations, [string, string]>
  queryAnswers!: Table<CachedQueryAnswer, [string, string]>
  cacheOwnership!: EntityTable<CacheOwnership, "id">

  sqliteMirror: SqliteMirror | null = null
  sqliteBoot: Promise<void> | null = null
  private storageReconnectingNow = false
  private closedForGood = false
  private readonly storageReconnectingListeners = new Set<() => void>()

  private upgradeRecoveryAvailable = true

  constructor(name: string, owner?: string) {
    super(name)

    this.version(1).stores({
      workspaces: "id, slug, _cachedAt",
      [LEGACY_WORKSPACE_USERS_STORE]: "id, workspaceId, userId, _cachedAt",
      streams: "id, workspaceId, type, [workspaceId+type], _cachedAt",
      events: "id, streamId, sequence, [streamId+sequence], eventType, _clientId, _cachedAt",
      users: "id, email, _cachedAt",
      pendingMessages: "clientId, streamId, createdAt",
      syncCursors: "key, updatedAt",
    })

    this.version(2).stores({
      draftScratchpads: "id, workspaceId, createdAt",
    })

    this.version(3).stores({
      draftMessages: "id, workspaceId, updatedAt",
    })

    this.version(4).stores({
      personas: "id, workspaceId, slug, _cachedAt",
    })

    this.version(5).stores({
      users: "id, email, slug, _cachedAt",
    })

    this.version(6)
      .stores({})
      .upgrade((tx) => {
        return tx.table("draftMessages").clear()
      })

    this.version(7)
      .stores({
        [LEGACY_WORKSPACE_USERS_STORE]: "id, workspaceId, userId, slug, _cachedAt",
        users: "id, email, _cachedAt",
      })
      .upgrade((tx) => {
        return Promise.all([tx.table(LEGACY_WORKSPACE_USERS_STORE).clear(), tx.table("users").clear()])
      })

    this.version(8)
      .stores({})
      .upgrade((tx) => {
        return tx.table(LEGACY_WORKSPACE_USERS_STORE).clear()
      })

    this.version(9)
      .stores({})
      .upgrade((tx) => {
        return tx.table(LEGACY_WORKSPACE_USERS_STORE).clear()
      })

    this.version(10)
      .stores({})
      .upgrade((tx) => {
        return tx.table(LEGACY_WORKSPACE_USERS_STORE).clear()
      })

    this.version(11)
      .stores({
        [LEGACY_WORKSPACE_USERS_STORE]: "id, workspaceId, workosUserId, email, slug, _cachedAt",
        users: null,
      })
      .upgrade((tx) => {
        return tx.table(LEGACY_WORKSPACE_USERS_STORE).clear()
      })

    this.version(12)
      .stores({
        workspaceUsers: "id, workspaceId, workosUserId, email, slug, _cachedAt",
        [LEGACY_WORKSPACE_USERS_STORE]: null,
      })
      .upgrade((tx) => tx.table("workspaceUsers").clear())

    this.version(13).stores({
      streamMemberships: "id, workspaceId, streamId, _cachedAt",
      dmPeers: "id, workspaceId, streamId, _cachedAt",
    })

    this.version(14).stores({
      bots: "id, workspaceId, _cachedAt",
    })

    this.version(15).stores({
      unreadState: "id, workspaceId",
      userPreferences: "id, workspaceId",
    })

    this.version(16)
      .stores({
        events: "id, workspaceId, streamId, sequence, [streamId+sequence], eventType, _clientId, _cachedAt",
      })
      .upgrade((tx) => tx.table("events").clear())

    this.version(17).stores({
      workspaceMetadata: "id, workspaceId",
    })

    this.version(18).stores({
      pendingOperations: "id, workspaceId, type, createdAt",
    })

    this.version(19).stores({
      events:
        "id, workspaceId, streamId, sequence, [streamId+sequence], eventType, [streamId+eventType], _clientId, _cachedAt, _status",
    })

    this.version(20)
      .stores({
        events:
          "id, workspaceId, streamId, sequence, [streamId+sequence], [streamId+_sequenceNum], eventType, [streamId+eventType], _clientId, _cachedAt, _status",
      })
      .upgrade((tx) => tx.table("events").clear())

    this.version(21).stores({
      codeBlockCollapse: "id, messageId, updatedAt",
    })

    this.version(22)
      .stores({
        markdownBlockCollapse: "id, messageId, kind, updatedAt",
        codeBlockCollapse: null,
      })
      .upgrade(async (tx) => {
        const oldRows = await tx.table("codeBlockCollapse").toArray()
        const migrated = oldRows.flatMap((row) => {
          const id = typeof row.id === "string" ? row.id : ""
          const separator = id.indexOf(":")
          if (separator <= 0 || separator === id.length - 1) return []
          const messageId = id.slice(0, separator)
          const hash = id.slice(separator + 1)
          return [
            {
              id: `${messageId}:code:${hash}`,
              messageId,
              kind: "code" as const,
              collapsed: Boolean(row.collapsed),
              updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : Date.now(),
            },
          ]
        })
        if (migrated.length > 0) {
          await tx.table("markdownBlockCollapse").bulkPut(migrated)
        }
      })

    this.version(23).stores({
      linkPreviewCollapse: "id, messageId, updatedAt",
    })

    this.version(24).stores({
      savedMessages:
        "id, workspaceId, messageId, status, [workspaceId+status+_savedAtMs], [workspaceId+status+_statusChangedAtMs], _cachedAt",
    })

    this.version(25)
      .stores({
        savedMessages:
          "id, workspaceId, messageId, status, [workspaceId+status+_savedAtMs], [workspaceId+status+_statusChangedAtMs], [workspaceId+status+_reminderFiredAtMs], _cachedAt",
      })
      .upgrade(async (tx) => {
        await tx
          .table("savedMessages")
          .toCollection()
          .modify((row: { reminderSentAt: string | null; _reminderFiredAtMs?: number }) => {
            row._reminderFiredAtMs = row.reminderSentAt ? Date.parse(row.reminderSentAt) : 0
          })
      })

    this.version(26).stores({
      stashedDrafts: "id, workspaceId, scope, [workspaceId+scope], createdAt",
    })

    this.version(27).stores({
      scheduledMessages:
        "id, workspaceId, streamId, status, [workspaceId+status+_scheduledForMs], [workspaceId+status+_statusChangedAtMs], [workspaceId+streamId+status+_scheduledForMs], _cachedAt",
    })

    this.version(28)
      .stores({})
      .upgrade((tx) => tx.table("bots").clear())

    this.version(29).stores({
      e2eKeys: "id, [workspaceId+userId], workspaceId, _cachedAt",
    })

    this.version(30).stores({
      labels: "id, workspaceId, visibility, [workspaceId+visibility], creatorUserId, _cachedAt",
      labelMemberships: "id, workspaceId, labelId, userId, [workspaceId+userId], [workspaceId+labelId], _cachedAt",
    })

    this.version(31).stores({
      e2eDeviceKeys: "id, [workspaceId+userId], workspaceId",
    })

    this.version(32).stores({
      labelAssignments: "id, workspaceId, labelId, _cachedAt",
    })

    this.version(33).stores({
      sidebarConfigs: "id, workspaceId",
    })

    this.version(34)
      .stores({
        drafts: "id, workspaceId, scope, [workspaceId+scope], clientUpdatedAt",
        composerLoaded: "scope, workspaceId",
        draftMessages: null,
        stashedDrafts: null,
      })
      .upgrade(async (tx) => {
        const [messages, stashes] = await Promise.all([
          tx.table("draftMessages").toArray(),
          tx.table("stashedDrafts").toArray(),
        ])

        const draftRows: CachedDraft[] = []
        const loadedRows: ComposerLoaded[] = []

        for (const message of messages) {
          const row = message as {
            id: string
            workspaceId: string
            contentJson: JSONContent
            attachments?: DraftAttachment[]
            contextRefs?: DraftContextRef[]
            updatedAt?: number
          }
          const id = generateLocalDraftId()
          draftRows.push({
            id,
            workspaceId: row.workspaceId,
            scope: row.id,
            contentJson: row.contentJson,
            attachments: row.attachments ?? [],
            contextRefs: row.contextRefs,
            clientUpdatedAt: row.updatedAt ?? Date.now(),
          })
          loadedRows.push({ scope: row.id, workspaceId: row.workspaceId, draftId: id })
        }

        for (const stash of stashes) {
          const row = stash as {
            workspaceId: string
            scope: string
            contentJson: JSONContent
            attachments?: DraftAttachment[]
            createdAt?: number
          }
          draftRows.push({
            id: generateLocalDraftId(),
            workspaceId: row.workspaceId,
            scope: row.scope,
            contentJson: row.contentJson,
            attachments: row.attachments ?? [],
            clientUpdatedAt: row.createdAt ?? Date.now(),
          })
        }

        if (draftRows.length > 0) await tx.table("drafts").bulkPut(draftRows)
        if (loadedRows.length > 0) await tx.table("composerLoaded").bulkPut(loadedRows)
      })

    this.version(35)
      .stores({
        labels: "id, workspaceId, creatorUserId, _cachedAt",
        labelMemberships: null,
      })
      .upgrade((tx) => {
        return tx.table("labels").clear()
      })

    this.version(36).stores({
      conversations: "id, workspaceId, [workspaceId+_lastActivityMs], _cachedAt",
    })

    this.version(37).stores({})

    this.version(38).stores({
      boardHiddenConversations: "id, workspaceId, [workspaceId+hiddenAt]",
      boardMutedStreams: "id, workspaceId",
    })

    this.version(39).stores({
      uploadJobs: "attachmentId, workspaceId",
    })

    this.version(40).stores({})

    this.version(41).stores({})

    this.version(42)
      .stores({
        slots: "[streamId+slotKey], streamId, workspaceId, _cachedAt",
      })
      .upgrade(() => undefined)

    this.version(43).stores({
      streamReadState: "id, workspaceId, streamId, _cachedAt",
    })

    this.version(44).stores({})

    this.version(45).stores({
      streamContextItems:
        "key, workspaceId, streamId, rootStreamId, [workspaceId+sourceMessageId], [rootStreamId+occurredAt], [streamId+occurredAt], [groupRef+occurredAt]",
    })

    this.version(46).stores({
      conversationMessages: "messageId, conversationId, workspaceId",
    })

    this.version(47).stores({
      events:
        "id, workspaceId, streamId, sequence, [streamId+sequence], [streamId+_sequenceNum], eventType, [streamId+eventType], _clientId, _cachedAt, _status, payload.messageId",
    })

    this.version(48).stores({
      composerTarget: "host, workspaceId",
      conversations: "id, workspaceId, [workspaceId+_lastActivityMs], _cachedAt, *conversation.messageIds",
    })

    this.version(49).stores({
      cacheOwnership: "id",
    })

    this.version(50).stores({
      streamConnections: "[workspaceId+id], [workspaceId+streamId]",
    })

    this.version(51).stores({})

    this.version(52)
      .stores({
        [STREAMS_STORE]: "[workspaceId+id], workspaceId, type, [workspaceId+type], _cachedAt",
        [SLOTS_STORE]: "[workspaceId+streamId+slotKey], [workspaceId+streamId], workspaceId, _cachedAt",
        [BOARD_MUTED_STREAMS_STORE]: "[workspaceId+id], workspaceId",
        streams: null,
        slots: null,
        boardMutedStreams: null,
      })
      .upgrade(async (tx) => {
        await moveRows(tx, "streams", STREAMS_STORE)
        await moveRows(tx, "slots", SLOTS_STORE)
        await moveRows(tx, "boardMutedStreams", BOARD_MUTED_STREAMS_STORE)
      })

    this.version(53)
      .stores({
        [EVENTS_STORE]:
          "[workspaceId+id], [workspaceId+streamId], [workspaceId+streamId+_sequenceNum], [workspaceId+streamId+eventType], [workspaceId+payload.messageId], _status",
        events: null,
      })
      .upgrade(async (tx) => {
        await moveRows(tx, "events", EVENTS_STORE)
      })

    this.version(54)
      .stores({
        [CONVERSATIONS_STORE]: "[workspaceId+id], workspaceId, [workspaceId+_lastActivityMs], *conversation.messageIds",
        [CONVERSATION_MESSAGES_STORE]: "[workspaceId+messageId], [workspaceId+conversationId]",
        [BOARD_HIDDEN_CONVERSATIONS_STORE]: "[workspaceId+id], workspaceId",
        [STREAM_CONTEXT_ITEMS_STORE]:
          "[workspaceId+key], [workspaceId+sourceMessageId], [workspaceId+rootStreamId+occurredAt], [workspaceId+streamId+occurredAt], [workspaceId+groupRef+occurredAt]",
        conversations: null,
        conversationMessages: null,
        boardHiddenConversations: null,
        streamContextItems: null,
      })
      .upgrade(async (tx) => {
        await moveRows(tx, "conversations", CONVERSATIONS_STORE)
        await moveRows(tx, "conversationMessages", CONVERSATION_MESSAGES_STORE)
        await moveRows(tx, "boardHiddenConversations", BOARD_HIDDEN_CONVERSATIONS_STORE)
        await moveRows(tx, "streamContextItems", STREAM_CONTEXT_ITEMS_STORE)
      })

    this.version(55)
      .stores({
        [WORKSPACE_USERS_STORE]: "[workspaceId+id], workspaceId",
        [PERSONAS_STORE]: "[workspaceId+id], workspaceId",
        workspaceUsers: null,
        personas: null,
      })
      .upgrade(async (tx) => {
        await moveRows(tx, "workspaceUsers", WORKSPACE_USERS_STORE)
        await moveRows(tx, "personas", PERSONAS_STORE)
      })

    this.version(56)
      .stores({
        [COMPOSER_LOADED_STORE]: "[workspaceId+scope], workspaceId",
        [COMPOSER_TARGET_STORE]: "[workspaceId+host], workspaceId",
        composerLoaded: null,
        composerTarget: null,
      })
      .upgrade(async (tx) => {
        await moveRows(tx, "composerLoaded", COMPOSER_LOADED_STORE)
        await moveRows(tx, "composerTarget", COMPOSER_TARGET_STORE)
      })

    this.version(56).stores({
      actorCopies: "[workspaceId+id], workspaceId",
    })

    this.version(57).stores({
      docStates: "[workspaceId+docId], workspaceId",
    })

    this.version(58).stores({
      [SQLITE_INCARNATION_STORE]: "id",
      ...sqliteMarksSchema(this.tables.map((table) => table.name).filter(isMirroredStore)),
    })

    this.version(59).stores({})

    this.version(60).stores({})

    this.version(61).stores({
      streamConversations: "[workspaceId+streamId], workspaceId",
      ...sqliteMarksSchema(["streamConversations"]),
    })

    this.version(62).stores({})

    this.version(63).stores({
      queryAnswers: "[workspaceId+key], workspaceId",
      ...sqliteMarksSchema(["queryAnswers"]),
    })

    this.composerLoaded = this.table(COMPOSER_LOADED_STORE)
    this.composerTarget = this.table(COMPOSER_TARGET_STORE)
    this.workspaceUsers = this.table(WORKSPACE_USERS_STORE)
    this.personas = this.table(PERSONAS_STORE)
    this.streams = this.table(STREAMS_STORE)
    this.slots = this.table(SLOTS_STORE)
    this.boardMutedStreams = this.table(BOARD_MUTED_STREAMS_STORE)
    this.events = this.table(EVENTS_STORE)
    this.conversations = this.table(CONVERSATIONS_STORE)
    this.conversationMessages = this.table(CONVERSATION_MESSAGES_STORE)
    this.boardHiddenConversations = this.table(BOARD_HIDDEN_CONVERSATIONS_STORE)
    this.streamContextItems = this.table(STREAM_CONTEXT_ITEMS_STORE)

    this.use(transactionMiddleware)
    this.use(createSqliteMirrorMiddleware(() => this.sqliteMirror))

    this.on(
      "ready",
      () => {
        const routable = this.sqliteMirror?.whenRoutable()
        return routable && Dexie.Promise.resolve(routable)
      },
      true
    )
    if (owner) this.on("ready", () => claimCacheOwnership(this, owner), true)

    this.on("versionchange", () => {
      this.close()
      if (typeof window !== "undefined" && typeof window.location?.reload === "function") window.location.reload()
      return false
    })
  }

  override close(options?: { disableAutoOpen: boolean }): void {
    super.close(options)
    if (options?.disableAutoOpen !== false) this.closedForGood = true
  }

  override hasBeenClosed(): boolean {
    return this.closedForGood
  }

  get storageReconnecting(): boolean {
    return this.storageReconnectingNow
  }

  reportStorageReconnecting(reconnecting: boolean): void {
    if (this.storageReconnectingNow === reconnecting) return
    this.storageReconnectingNow = reconnecting
    for (const listener of this.storageReconnectingListeners) listener()
  }

  onStorageReconnecting(listener: () => void): () => void {
    this.storageReconnectingListeners.add(listener)
    return () => this.storageReconnectingListeners.delete(listener)
  }

  override open(): PromiseExtended<Dexie> {
    this.closedForGood = false
    const gate = this.sqliteBoot
    if (gate) return Dexie.Promise.resolve(gate).then(() => this.openNow()) as PromiseExtended<Dexie>
    return this.openNow()
  }

  private openNow(): PromiseExtended<Dexie> {
    return super.open().catch((error: unknown) => {
      if (!this.upgradeRecoveryAvailable || !isRecoverableOpenFailure(error)) throw error
      if (this.sqliteMirror) throw error
      this.upgradeRecoveryAvailable = false
      console.error(`[db] upgrade failed for ${this.name}; deleting the cache and reopening cold`, error)
      this.close()
      return Dexie.delete(this.name).then(() => this.open()) as PromiseExtended<Dexie>
    })
  }
}

async function claimCacheOwnership(database: ThreaDatabase, owner: string): Promise<void> {
  const marker = await database.cacheOwnership.get(CACHE_OWNER_ID)
  if (marker?.workosUserId === owner) return
  if (marker) {
    console.error(`[db] ${database.name} holds ${marker.workosUserId}'s data, not ${owner}'s; rebuilding it cold`)
    await Promise.all(database.tables.map((table) => table.clear()))
  }
  await database.cacheOwnership.put({ id: CACHE_OWNER_ID, workosUserId: owner })
}

const RECOVERABLE_OPEN_FAILURE_NAMES: ReadonlySet<string> = new Set([
  "QuotaExceededError",
  "AbortError",
  "UpgradeError",
])

function isRecoverableOpenFailure(error: unknown): boolean {
  let current = error
  for (let depth = 0; current && depth < 5; depth++) {
    const name = (current as { name?: unknown }).name
    if (typeof name === "string" && RECOVERABLE_OPEN_FAILURE_NAMES.has(name)) return true
    current = (current as { inner?: unknown }).inner
  }
  return false
}

let activeDb: ThreaDatabase = new ThreaDatabase("threa")

export function accountDbName(workosUserId: string): string {
  return `${ACCOUNT_DB_PREFIX}${workosUserId}`
}

const ACCOUNT_DB_PREFIX = "threa_v2_"

export function setActiveDb(instance: ThreaDatabase): void {
  activeDb = instance
}

export interface AccountWriteContext {
  generation: number
  database: ThreaDatabase
}

export function getActiveDb(): ThreaDatabase {
  return activeDb
}

export const db: ThreaDatabase = new Proxy(Object.create(null) as ThreaDatabase, {
  get(_t, prop) {
    const value = Reflect.get(activeDb, prop, activeDb)
    return typeof value === "function" ? value.bind(activeDb) : value
  },
  set(_t, prop, value) {
    return Reflect.set(activeDb, prop, value, activeDb)
  },
  has(_t, prop) {
    return Reflect.has(activeDb, prop)
  },
})

export async function clearAllCachedData(): Promise<void> {
  try {
    await Promise.all([
      db.workspaces.clear(),
      db.workspaceUsers.clear(),
      db.streams.clear(),
      db.streamMemberships.clear(),
      db.streamReadState.clear(),
      db.dmPeers.clear(),
      db.events.clear(),
      db.personas.clear(),
      db.bots.clear(),
      db.actorCopies.clear(),
      db.syncCursors.clear(),
      db.unreadState.clear(),
      db.userPreferences.clear(),
      db.workspaceMetadata.clear(),
      db.pendingOperations.clear(),
      db.markdownBlockCollapse.clear(),
      db.linkPreviewCollapse.clear(),
      db.savedMessages.clear(),
      db.scheduledMessages.clear(),
      db.e2eKeys.clear(),
      db.labels.clear(),
      db.labelAssignments.clear(),
      db.sidebarConfigs.clear(),
      db.conversations.clear(),
      db.conversationMessages.clear(),
      db.streamConversations.clear(),
      db.queryAnswers.clear(),
      db.streamContextItems.clear(),
      db.slots.clear(),
      db.streamConnections.clear(),
      db.docStates.clear(),
      db.e2eDeviceKeys.clear(),
    ])
  } finally {
    const [
      { resetWorkspaceStoreCache },
      { resetStreamStoreCache },
      { resetDraftStoreCache },
      { resetUploadManager },
      { resetRowConfirmations },
    ] = await Promise.all([
      import("@/stores/workspace-store"),
      import("@/stores/stream-store"),
      import("@/stores/draft-store"),
      import("@/lib/uploads/upload-manager"),
      import("@/sync/bootstrap-diff"),
    ])
    resetWorkspaceStoreCache()
    resetStreamStoreCache()
    resetDraftStoreCache()
    resetUploadManager()
    resetRowConfirmations()
  }
}
