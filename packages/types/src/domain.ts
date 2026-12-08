/**
 * Wire types for domain entities.
 *
 * These types represent the JSON format sent over HTTP/WebSocket.
 * - Timestamps are ISO 8601 strings
 * - BigInt sequences are strings
 *
 * Backend serializes Date/BigInt to these formats before sending.
 * Frontend uses these types directly.
 */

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
} from "./constants"
import type { ThreaDocument } from "./prosemirror"
import type { EnclaveSealedMessage, EnclaveSskWrap } from "./api"

export interface Workspace {
  id: string
  name: string
  slug: string
  region?: string
  tier: WorkspaceTier
  /** Null for an org workspace nobody has claimed yet. */
  createdBy: string | null
  /** S3 key base (avatars/{workspaceId}/workspace/{timestamp}); null shows the Threa logo. */
  iconKey: string | null
  createdAt: string
  updatedAt: string
}

export interface User {
  id: string
  workspaceId: string
  /** Null for a user nobody has claimed yet; such a user cannot sign in. */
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
  /** Cosmetic status emoji shortcode (no colons), e.g. `"dart"`. Null when unset. */
  statusEmoji: string | null
  /** Cosmetic status text shown beside the avatar. Null when unset. */
  statusText: string | null
  /** ISO 8601 instant the status auto-clears at, or null for indefinite. */
  statusExpiresAt: string | null
  /** Whether the active status silences notifications for its lifetime (do-not-disturb). */
  statusPausesNotifications: boolean
  /** ISO 8601 instant a manual notification pause ends, or null when not on a timed pause. */
  notificationsPausedUntil: string | null
  /** True when the user paused notifications indefinitely ("until I turn it back on"). */
  notificationsPausedIndefinitely: boolean
  setupCompleted: boolean
  joinedAt: string
  /** The host workspace a shared channel copied this user from; null for this workspace's own people. */
  originWorkspaceId?: string | null
}

/**
 * Get the display URL for an avatar image.
 * avatarUrl stores the S3 key base path (avatars/{workspaceId}/{userId}/{timestamp}).
 * This constructs a workspace-scoped backend URL that serves the image.
 */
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

/** The tile to draw a workspace icon from at `displaySize` CSS px: 64 stays sharp up to 32 px on a 2x screen. */
export function workspaceIconTileFor(displaySize: number): 256 | 64 {
  return displaySize <= 32 ? 64 : 256
}

export function getCustomEmojiUrl(workspaceId: string, emojiId: string): string {
  return `/api/workspaces/${workspaceId}/emojis/custom/${emojiId}.webp`
}

const VARIATION_SELECTOR_16 = 0xfe0f

/** Noto's file stem for a glyph: its code points without U+FE0F, lowercase hex padded to 4, joined by `_`. */
export function emojiArtStem(glyph: string): string {
  return Array.from(glyph, (char) => char.codePointAt(0)!)
    .filter((codePoint) => codePoint !== VARIATION_SELECTOR_16)
    .map((codePoint) => codePoint.toString(16).padStart(4, "0"))
    .join("_")
}

/**
 * Shared parse for a prefixed (bot/persona) avatar base path. The key format is
 * `avatars/{workspaceId}/{kind}/{subjectId}/{timestamp}` and the served URL is
 * `/api/workspaces/{workspaceId}/{kind}/{subjectId}/avatar/{timestamp}.{size}.webp`
 * — identical for bots and personas but for the `kind` segment, so both callers
 * route through here rather than duplicating the parse.
 */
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

/**
 * Get the display URL for a bot avatar image.
 * avatarUrl stores the S3 key base path (avatars/{workspaceId}/bots/{botId}/{timestamp}).
 */
export function getBotAvatarUrl(
  workspaceId: string,
  avatarUrl: string | null | undefined,
  size: 256 | 64
): string | undefined {
  return getPrefixedAvatarUrl("bots", workspaceId, avatarUrl, size)
}

/**
 * Get the display URL for a custom persona avatar image.
 * avatarUrl stores the S3 key base path (avatars/{workspaceId}/personas/{personaId}/{timestamp}).
 */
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
  /** `'email'` invites have an email at creation; `'link'` invites bind email at claim time. */
  kind: WorkspaceInvitationKind
  /** Null until a `'link'` invite is claimed by a recipient. */
  email: string | null
  role: WorkspaceRoleSlug
  invitedBy: string
  status: InvitationStatus
  /** Admin-only memo. Only set on `'link'` invites; never returned by public surfaces. */
  note: string | null
  createdAt: string
  expiresAt: string | null
  acceptedAt: string | null
  /** Null means unlimited successful joins. */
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
  /** Markdown projection of the description (derived from `descriptionJson`). */
  description: string | null
  /**
   * Canonical rich-text description (ProseMirror), mirroring `Message.contentJson`.
   * `null` when the stream has no rich description; absent on cached rows synced
   * before rich descriptions shipped — render those from `description` markdown.
   * The backend always sends it (possibly `null`) on a freshly-fetched stream.
   */
  descriptionJson?: ThreaDocument | null
  visibility: Visibility
  parentStreamId: string | null
  /**
   * Canonical id of the timeline item a thread anchors on: `msg_…` for a
   * message, `event_…` for a card. The one anchor track (INV-2 prefix is the
   * discriminator). Null on non-thread streams.
   */
  parentAnchorId?: string | null
  rootStreamId: string | null
  /**
   * Live reply count for a thread stream (0 for non-threads). Maintained on the
   * thread row itself. Absent on legacy cached rows synced before this shipped —
   * treat a missing value as 0 (a freshly-fetched thread always carries it).
   */
  replyCount?: number
  /**
   * Timestamp of the thread's most recent non-deleted reply, or null when it has
   * none. Absent on legacy cached rows synced before this shipped.
   */
  lastReplyAt?: string | null
  /**
   * All-time count of the stream's non-deleted messages, kept live by
   * `stream:message_count`. Absent until a pre-existing stream has been counted,
   * and on legacy cached rows — render nothing rather than a guess.
   */
  messageCount?: number
  /** Increments on every `messageCount` write; the newer copy wins on merge. */
  messageCountRevision?: number
  companionMode: CompanionMode
  companionPersonaId: string | null
  /**
   * GAM memory automation gate. Absent on legacy cached rows synced before this
   * shipped — treat a missing value as `"auto"` (the backend column is
   * `NOT NULL DEFAULT 'auto'`, so a freshly-fetched stream always carries it).
   */
  memoryMode?: MemoryMode
  /**
   * System purpose of the stream (`StreamPurposes`), or `null`/absent for an
   * ordinary user-facing stream. `persona_test` marks the ephemeral scratchpad
   * bound to a persona-editor draft — a real stream that mounts and runs turns,
   * but is excluded from the sidebar and workspace stream lists (it's a
   * workbench, not a channel). Absent on legacy cached rows synced before this
   * shipped — treat a missing value as `null`.
   */
  purpose?: StreamPurpose | null
  /**
   * The workspace a partner's copy of a shared channel, or a thread in it, was
   * copied from; null/absent on an ordinary stream. Absent on legacy cached rows.
   */
  originWorkspaceId?: string | null
  /** When the share behind a partner's copy ended; the copy reads but takes no writes until it comes back. */
  disconnectedAt?: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
  archivedAt: string | null
  /**
   * End-to-end encryption metadata. Absent on plaintext streams; populated
   * when the backend has joined against `e2e_streams`. The composer
   * keys off `e2eEnabled === true` to decide whether to encrypt; the render
   * path keys off `Message.ciphertext` per-row.
   */
  e2eEnabled?: boolean
  e2eOwnerKeyId?: string | null
  /**
   * Non-human actors invited into this E2E stream — each has the stream key
   * wrapped to it and may reply. An empty array is an E2E stream with no
   * invited agent. Undefined only on plaintext (non-E2E) streams, where the
   * E2E JOIN is omitted entirely.
   */
  e2eActors?: E2eActor[]
  /**
   * The stream's display name sealed under the SSK (base64 ciphertext + its
   * `StreamEnvelope` framing, typed `unknown` to keep this package crypto-free).
   * Both null until the stream is first renamed while E2E. An unlocked client
   * decrypts and prefers this; `displayName` above stays the locked-state
   * fallback. Present (possibly null) only on E2E streams.
   */
  sealedNameCiphertext?: string | null
  sealedNameEnvelope?: unknown | null
}

/** A non-human participant the stream key is wrapped to in an E2E stream. */
export interface E2eActor {
  kind: E2eActorKind
  /**
   * The concrete principal this actor row pins: a bot's `bot_id`, or the
   * `E2E_ENCLAVE_ACTOR_ID` sentinel for the enclave. The SSK is wrapped to this
   * principal's live keys, so swapping the underlying bot requires a new invite.
   */
  actorId: string
  /** The actor's public-key id the SSK is wrapped to, once a key is registered. */
  keyId?: string | null
}

/** Preview of the last message in a stream for sidebar display */
export interface LastMessagePreview {
  authorId: string
  authorType: AuthorType
  content: string
  createdAt: string
}

/** Stream with optional last message preview, for sidebar listing */
export interface StreamWithPreview extends Stream {
  lastMessagePreview: LastMessagePreview | null
}

/** Explorer facts for one readable stream; `activity[i]` counts messages in the 24h window ending `i` days ago. */
export interface StreamDirectoryStats {
  streamId: string
  memberCount: number
  /** Up to five member ids, most recently joined first. */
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

/**
 * Stream participation only — membership carries no read state. The read
 * watermark lives in `stream_read_state` (served via `StreamReadFrontier`),
 * never here (membership ≠ access ≠ read state).
 */
export interface StreamMember {
  streamId: string
  memberId: string
  notificationLevel: NotificationLevel | null
  joinedAt: string
}

/**
 * What a bot runtime declares it can emit, sent in the optional `manifest` block
 * on `bot:hello` and persisted per instance. A null/absent manifest is the
 * legacy default output profile (reply + trace, no sources) and is NOT enforced;
 * once a runtime declares a manifest, the verb boundary loudly rejects anything
 * it didn't declare (Phase 2.3b reject-undeclared).
 */
export interface BotOutputManifest {
  /** Emits a final reply message via `/complete`. */
  reply: boolean
  /** POSTs `/steps` trace frames. */
  trace: boolean
  /** Attaches citation sources on `/complete`. */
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

/**
 * User-defined organizational label. Every label is private — owned by and
 * visible to its creating actor only. The label's text is its external
 * identity: slugs are unique per owner on `(workspaceId, creatorUserId, slug)`
 * (DB enforces via a partial unique index, ignoring archived rows), so a name
 * resolves to exactly one of an actor's labels.
 *
 * `creatorActorType` + `creatorUserId` identify the creator. For a user-created
 * label `creatorActorType` is `"user"` and `creatorUserId` is a UserId; for a
 * bot-created label (public API) it is `"bot"` and `creatorUserId` carries the
 * bot id. The id alone is unambiguous (user/bot ids never collide), so existing
 * `creatorUserId === currentUserId` viewer checks stay correct.
 */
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
  /** When non-null, the label is soft-archived and excluded from the list. */
  archivedAt: string | null
}

/**
 * A label applied to a resource (a stream today; messages/users/attachments
 * later — `resourceType` is the polymorphic discriminator). Viewer-scoped:
 * `userId` is the actor who applied it, and assignments are private to that
 * actor, like the label itself. Resolve `labelId` against the actor's labels to
 * render; an assignment whose label is gone is ignored.
 */
export interface LabelAssignment {
  labelId: string
  resourceType: LabelableResourceType
  resourceId: string
  /** Discriminator for `userId`: `"user"` (a UserId) or `"bot"` (a bot id). */
  actorType: LabelActorType
  userId: string
  workspaceId: string
  assignedAt: string
}

/**
 * The actor that creates or applies a label — a workspace user or a bot (the
 * latter only reachable through the public API). `id` is a UserId when `type`
 * is `"user"` and a bot id when `"bot"`.
 */
export interface LabelActor {
  type: LabelActorType
  id: string
}

/**
 * Aggregate of the thread rooted at a parent message, attached to message
 * read payloads so the timeline's thread card can render latest-reply preview
 * + participant avatars without another round-trip. Null when the message has
 * no thread or zero non-deleted replies.
 *
 * `latestReply.contentMarkdown` is raw markdown — frontend must strip via
 * `stripMarkdownToInline()` before rendering (INV-60).
 */
export interface ThreadSummary {
  lastReplyAt: string
  /**
   * Distinct actors (users, personas, bots) who have posted in the thread,
   * capped at 3 (backend enforced), ordered by first reply. Includes
   * `actorType` so the frontend can resolve persona/bot avatars — filtering
   * to users-only would hide Ariadne and other personas from the avatar
   * stack even though they're legitimate thread participants.
   */
  participants: Array<{ id: string; type: AuthorType }>
  latestReply: {
    messageId: string
    actorId: string
    actorType: AuthorType
    contentMarkdown: string
  }
  /**
   * The thread stream's own `archivedAt`. Optional because summaries cached
   * before the field shipped lack it; a missing value reads as live.
   */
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
  /**
   * Aggregated thread preview. Absent when the message has no replies; omitted
   * on write-path responses (create/edit/react) where computing it would cost a
   * second query for no benefit. Populated on bootstrap reads.
   */
  threadSummary?: ThreadSummary
  sentVia: string | null
  /**
   * How this message's conversation was decided (see {@link ConversationIntent}).
   * `null` → the boundary-extractor inferred it; a value → the sender declared it
   * at send time and the extractor leaves it locked. Always present on the wire,
   * matching the non-nullable shape of the backend repository type.
   */
  conversationIntent: ConversationIntent | null
  reactions: Record<string, string[]>
  /**
   * Arbitrary key/value references attached by the sender (e.g. external system IDs).
   * Keys under `threa.*` are reserved for system-generated metadata.
   * Queried with AND-containment semantics via the public API.
   */
  metadata: Record<string, string>
  /** 1 for the original body, +1 per edit. What a pinned reference resolves against. */
  revision: number
  editedAt: string | null
  deletedAt: string | null
  createdAt: string
  /**
   * E2E payload — populated only on messages from an `e2e_streams` stream.
   * `contentJson` / `contentMarkdown` carry a placeholder; consumers branch
   * on `ciphertext != null` to drive decrypt before render. `ciphertext` is
   * base64-encoded so it can travel over JSON.
   */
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
  /**
   * Dense per-stream position over viewer-visible timeline rows
   * (TIMELINE_BROADCAST_EVENT_TYPES), serialized as a string like `sequence`.
   * For any viewer the broadcast chain has no legitimate holes — a missing
   * number is always a real gap the client can backfill (INV-61). `null` for
   * event types outside the broadcast set (author-scoped command events,
   * patch-style edit/reaction rows) and for rows written before the counter
   * existed.
   */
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
  /**
   * Base path of an uploaded custom-persona avatar image, or null (emoji/initials
   * fallback). Resolve to a served URL with {@link getPersonaAvatarUrl}. Built-in
   * personas never carry one.
   */
  avatarUrl: string | null
  systemPrompt: string | null
  model: string
  temperature: number | null
  maxTokens: number | null
  enabledTools: string[] | null
  managedBy: PersonaManagedBy
  /**
   * Owning user for a personal (`managedBy: "user"`) persona; null for system
   * and workspace personas. A personal persona is visible/invokable only to its
   * owner (user-scoped-personas). Paired with `managedBy` by the
   * `personas_owner_user_id_shape` CHECK.
   */
  ownerUserId: string | null
  status: PersonaStatus
  createdAt: string
  updatedAt: string
}

interface BotBase {
  id: string
  workspaceId: string
  /** Capability tags (e.g. `["interactive"]`). See BOT_TRAITS for the vocabulary. */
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

/**
 * Discriminated on `type`:
 * - `shared` bots are admin-managed and workspace-wide; `ownerUserId` is `null`.
 * - `personal` bots are owned by one user, who alone can manage them and grant
 *   them stream access; `ownerUserId` is non-null. `readsAsOwner` widens the
 *   bot's READ access to everything its owner can read (E2E streams excluded);
 *   participation stays gated by per-stream grants.
 */
export type Bot =
  | (BotBase & { type: "shared"; ownerUserId: null; readsAsOwner: false })
  | (BotBase & { type: "personal"; ownerUserId: string; readsAsOwner: boolean })

/**
 * A host workspace's persona or bot that wrote or reacted in a shared channel,
 * kept in a partner workspace under the host's id so the partner renders its
 * name. Display only: never a persona or bot of the partner's.
 */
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
  /**
   * True when the bytes in S3 are client-side ciphertext (E2E scratchpad). The
   * server holds opaque bytes only — the real filename/mime/size and the
   * decryption key ride inside the SSK-sealed message payload, never here.
   */
  e2eOnly: boolean
  createdAt: string
}

/**
 * Lightweight attachment info included in message events.
 * Contains only what's needed for display; download URLs fetched on-demand.
 */
export interface AttachmentSummary {
  id: string
  filename: string
  mimeType: string
  sizeBytes: number
  /**
   * Present only while the attachment is NOT yet shareable (reserved upload
   * still settling, or quarantined). Absence means settled-and-safe — viewers
   * render normally. Kept current via `attachment:upload_status_changed`
   * socket patches plus the bootstrap enrichment overlay.
   */
  safetyStatus?: AttachmentSafetyStatus
  /**
   * Reserved-upload workflow state, present only while an
   * `attachment_uploads` tracking row exists (in flight or failed). Lets
   * viewers distinguish "still uploading" from "upload failed" — both have
   * `safetyStatus: "pending_upload"`.
   */
  uploadStatus?: AttachmentUploadStatus
  /** Present for video attachments so the frontend knows transcoding state */
  processingStatus?: ProcessingStatus
  /**
   * Orientation-corrected intrinsic pixel dimensions for image attachments.
   * Present once the thumbnail worker has run; lets the UI reserve the image
   * box before any bytes load (no layout shift, no progressive reveal).
   */
  width?: number
  height?: number
  /** Present for audio attachments (`isAudioAttachment`) */
  audio?: AttachmentAudioSummary
}

export interface AttachmentAudioSummary {
  status: ProcessingStatus
  durationMs?: number
  /** Base64 of 200 peak bytes, loudest bucket = 255 */
  waveform?: string
  /** A re-encoded copy exists beside the upload. Absent when the upload already plays everywhere and is served as is. */
  normalized?: true
}

/**
 * Hover-preview sprite for a video. Tile `i` (row-major) shows the frame at
 * `i * intervalMs` and stands for `[i * intervalMs, (i + 1) * intervalMs)`.
 */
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

/**
 * Source reference for message citations.
 * Used by agents to provide sources for their responses.
 */
export interface SourceItem {
  /** Source type: web for external URLs, workspace for internal knowledge */
  type?: SourceType
  /** Display title of the source */
  title: string
  /** URL to the source (web URL or internal navigation link) */
  url: string
  /** Optional preview snippet of the source content */
  snippet?: string
}

export interface Conversation {
  id: string
  streamId: string
  workspaceId: string
  /** Message IDs whose primary conversation is this one, ordered by assignment time. */
  messageIds: string[]
  /** Distinct authors of the primary-assigned messages. */
  participantIds: string[]
  /**
   * Message IDs that are also assigned to this conversation but whose primary
   * lives elsewhere. Used for cross-conversation retrieval / memory; not surfaced
   * in chronological views.
   */
  secondaryMessageIds: string[]
  topicSummary: string | null
  topicSummarySource?: TitleSource | null
  topicSummaryRevision?: number
  topicSummaryUpdatedByUserId?: string | null
  /**
   * Rolling prose summary of what the conversation covers, maintained by the
   * boundary extractor on every pass that touches the conversation. Richer
   * than the 2-5 word topicSummary title; null until the extractor first
   * revisits the conversation.
   */
  summary: string | null
  completenessScore: number
  confidence: number
  status: ConversationStatus
  parentConversationId: string | null
  lastActivityAt: string
  createdAt: string
  updatedAt: string
}

/**
 * Conversation with computed temporal staleness.
 * Staleness is computed on read based on lastActivityAt.
 */
export interface ConversationWithStaleness extends Conversation {
  temporalStaleness: number
  effectiveCompleteness: number
}

/**
 * A conversation as a stream's list carries it: the aggregate plus its members
 * whose placement is still settling (see {@link BoardPost.settlingMessageIds}).
 */
export interface StreamConversation extends ConversationWithStaleness {
  settlingMessageIds: string[]
}

/**
 * The opening message of a board post — the conversation's first primary
 * message, rendered as the post body. A lean projection of {@link Message}: the
 * fields the board feed needs (author, content, reactions, time), not the full
 * timeline message. `null` on a post whose opening message was deleted.
 */
export interface BoardPostMessage {
  id: string
  /**
   * The stream this message lives in. A conversation can span its root and the
   * root's threads (one root), so each rendered message
   * carries its own origin; the client merges the rails of the streams a post's
   * members span and opens each message in its own stream.
   */
  streamId: string
  authorId: string
  authorType: AuthorType
  contentMarkdown: string
  reactions: Record<string, string[]>
  /** Attachments (images/files) on this message — rendered with gallery + download. */
  attachments: AttachmentSummary[]
  /** Completed link previews for this message. */
  linkPreviews: LinkPreviewSummary[]
  /**
   * Card content for the memos this body references, so an embed card renders
   * complete on its first frame here exactly as it does on the timeline. Absent
   * when the body cites none, or when the citing room can't uniformly read them.
   */
  memoEmbeds?: MemoEmbedSummary[]
  createdAt: string
  /** When the message was last edited, or null if never — drives the "(edited)"
   * affordance and the revisions dialog on the row (parity with the timeline). */
  editedAt: string | null
  /** When the message was soft-deleted, or null if live. A deleted row is
   * projected as a tombstone — it carries no content, reactions, attachments or
   * link previews — so a conversation can show "was deleted" without shipping
   * the deleted body. */
  deletedAt?: string | null
}

/**
 * A message gathered under a label, for the label landing page's Messages
 * section. Same lean rendering projection as {@link BoardPostMessage} — including
 * the `streamId` it lives in, so each labeled row (they span streams) renders its
 * author/context and opens in its own stream (`/w/:workspaceId/s/:streamId?m=:id`).
 */
export type LabeledMessage = BoardPostMessage

/**
 * One board post: a conversation (the grouping) surfaced as a feed post (the
 * unit). The card renders `openingMessage` as the post body and `recentMessages`
 * as the latest replies beneath it, with a collapsed "N more" gap between — so
 * the board reads as a re-organized timeline of messages rather than a
 * conversations list.
 */
export interface BoardPost {
  conversation: ConversationWithStaleness
  /**
   * The post's origin message: the conversation's first message, or — for a
   * thread conversation — the parent message in the parent stream the thread
   * descends from (it isn't a member of the thread conversation itself).
   */
  openingMessage: BoardPostMessage | null
  /**
   * Up to the last three reply messages (excluding the origin), chronological.
   * The collapsed card shows origin + a "N more" expander + these; expanding
   * fetches the full message list.
   */
  recentMessages: BoardPostMessage[]
  /** Total replies under the origin (excludes it). Drives the "N more" gap. */
  totalReplies: number
  /**
   * Distinct streams this post's rendered messages span — the conversation's root
   * and any threads an opening/recent message reaches under it (one root).
   * The client subscribes to each stream's rail so a
   * cross-stream member draws live; threads added after this snapshot arrive via
   * `conversation:message_assigned`.
   */
  streamIds: string[]
  /**
   * Whether this conversation has at least one active captured memo. Was the
   * retired Decisions lens's signal; kept one release so SW-cached bundles that
   * still filter that lens client-side keep working — removable next release
   * (see the memo batch read in conversations/service.ts).
   */
  hasCapturedMemo: boolean
  /**
   * Members of this conversation whose assignment is still SETTLING: the
   * extractor placed them with low confidence, so the placement is provisional
   * until a human engages with the message (reaction, save, re-file) or the
   * extraction window moves past it. Absence from this list means settled —
   * the wire never enumerates settled ids. Optional-free (always sent) so a
   * card can render the state without a second fetch.
   */
  settlingMessageIds: string[]
  /**
   * Whether this conversation is "mine" to the requesting viewer — they authored
   * or participate in it (`participant_ids`) or were `@`-mentioned on one of its
   * messages. The Mine lens signal. Like {@link hasCapturedMemo} this is a
   * board-level, viewer-scoped field computed per fetch (not on the conversation
   * aggregate the `conversation:*` events carry), so it is only as fresh as the
   * last board fetch — a viewer newly added/mentioned flips into Mine on the next
   * mount/reconnect reseed (INV-53), not live.
   */
  isMine: boolean
  /**
   * The effective root of the conversation's anchor stream (a top-level anchor
   * is its own root; a thread anchor resolves to its root channel/DM). The
   * board's stream-scope filter matches on this, so a thread-anchored
   * conversation stays in its channel's scope — mirroring the backend's
   * `COALESCE(root_stream_id, id)` rule without the client needing the stream
   * row. Optional because cached rows predate the field; the client falls back
   * to `conversation.streamId`.
   */
  rootStreamId?: string
  /**
   * The type of that effective root (`channel`/`dm`/`scratchpad`/`system` —
   * never `thread`). The board's stream-type filter matches on this, so a
   * conversation anchored in a thread counts as its root's type. Optional
   * because cached rows predate the field; the client fails OPEN (surfaces the
   * post) until a fetch reseeds it.
   */
  rootStreamType?: BoardScopeStreamType
  /**
   * Whether that effective root is archived. Like {@link hasCapturedMemo} and
   * {@link isMine} this is a per-fetch board-level flag (not on the conversation
   * aggregate the `conversation:*` events carry), so it's only as fresh as the
   * last board fetch. The board hides archived cards by default and only seeds
   * them when the viewer opts in (`?archived=true`), so this pins exactly the
   * cards the client must drop again when the viewer toggles archived back off —
   * a per-card signal that survives in IDB, unlike a workspace-streams lookup
   * (which needs the root row resolved; the client vetoes with that index too,
   * as the fresher signal when this flag is stale). Optional because cached rows
   * predate the field; the client fails OPEN (surfaces the post) until reseed.
   */
  rootArchived?: boolean
}

/**
 * A user-saved board lens: a named bookmark of
 * the board's filter state — a base lens plus stream (`?in=`/`?not-in=`),
 * stream-type (`?is=`/`?not-is=`), and label (`?label=`/`?not-label=`) filters.
 * It expands losslessly to the board URL, so a saved view reuses the existing
 * filter engine rather than defining a new predicate. Per-viewer.
 */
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

/**
 * Memo: Semantic pointer to valuable knowledge.
 * Following GAM paper: lightweight abstracts that guide retrieval at runtime.
 */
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
  /** Who wrote the memo: the passive extraction pipeline, or an agent (`save_memo` / reflective capture). */
  authoredByKind: AuthoredByKind
  /** The agent session that wrote this memo (agent authorship only). */
  sourceSessionId: string | null
  /** Visibility tier (roadmap 6.4): `user`-scoped memos are private to `scopeUserId`; `stream`/`workspace` are gated by stream access. */
  scope: MemoScope
  /** Owner of a `user`-scoped memo; null for `stream`/`workspace` scopes. */
  scopeUserId: string | null
  /** Set on a read-only copy of a memo another workspace captured in a channel it shares. */
  originWorkspaceId: string | null
  /** The participant who owes an action item, when its conversation made that clear; a suggestion. Null on every other type. */
  ownerUserId: string | null
  /** When an action item is due, when a date was stated. Null on every other type. */
  dueAt: string | null
  createdAt: string
  updatedAt: string
  archivedAt: string | null
  /** Post time of the oldest source message; null when none resolves. `createdAt` is when the memo was captured. */
  earliestSourceAt: string | null
  /** Post time of the newest source message; null when none resolves. */
  latestSourceAt: string | null
}

/**
 * Pending item in the memo processing queue.
 * Per-stream grouping for debounced batch processing.
 */
export interface PendingMemoItem {
  id: string
  workspaceId: string
  streamId: string
  itemType: PendingItemType
  itemId: string
  queuedAt: string
  processedAt: string | null
}

/**
 * Stream state for memo debounce logic.
 * Tracks last activity and processing times per stream.
 */
export interface MemoStreamState {
  workspaceId: string
  streamId: string
  lastProcessedAt: string | null
  lastActivityAt: string
}

/**
 * Structured data extracted from charts.
 * Fields use `| null` to match Zod schema output.
 */
export interface ChartData {
  chartType: string
  title: string | null
  axes: { x: string | null; y: string | null } | null
  dataPoints: Array<{ label: string; value: string | number }> | null
  trends: string[] | null
}

/**
 * Structured data extracted from tables.
 * Fields use `| null` to match Zod schema output.
 */
export interface TableData {
  headers: string[]
  rows: string[][]
  summary: string | null
}

/**
 * Structured data extracted from diagrams.
 * Fields use `| null` to match Zod schema output.
 */
export interface DiagramData {
  diagramType: string
  nodes: Array<{ id: string; label: string }> | null
  connections: Array<{ from: string; to: string; label: string | null }> | null
  description: string | null
}

/**
 * Section within a PDF document for large PDF navigation.
 */
export interface PdfSection {
  startPage: number
  endPage: number
  title: string
}

/**
 * Metadata for PDF extractions.
 */
export interface PdfMetadata {
  totalPages: number
  sizeTier: PdfSizeTier
  sections: PdfSection[]
}

/**
 * Section within a text file for large file navigation.
 */
export interface TextSection {
  /** Section type: "heading" for markdown, "key" for JSON, "rows" for CSV, "lines" for plain text */
  type: "heading" | "key" | "rows" | "lines"
  /** Section identifier (heading path, JSON key path, row range, line range) */
  path: string
  /** Human-readable title for the section */
  title: string
  /** Start line (0-indexed) */
  startLine: number
  /** End line (0-indexed, exclusive) */
  endLine: number
}

/**
 * Markdown-specific structure.
 */
export interface MarkdownStructure {
  /** Table of contents (heading paths) */
  toc: string[]
  /** Whether file contains code blocks */
  hasCodeBlocks: boolean
  /** Whether file contains tables */
  hasTables: boolean
}

/**
 * JSON-specific structure.
 */
export interface JsonStructure {
  /** Root type: object, array, or primitive */
  rootType: "object" | "array" | "primitive"
  /** Top-level keys (for objects) */
  topLevelKeys: string[] | null
  /** Array length (for arrays) */
  arrayLength: number | null
  /** Inferred schema description */
  schemaDescription: string | null
}

/**
 * CSV-specific structure.
 */
export interface CsvStructure {
  /** Column headers */
  headers: string[]
  /** Total row count (excluding header) */
  rowCount: number
  /** Sample of first few rows */
  sampleRows: string[][]
}

/**
 * Code-specific structure.
 */
export interface CodeStructure {
  /** Detected programming language */
  language: string
  /** Exports/definitions found */
  exports: string[] | null
  /** Import statements found */
  imports: string[] | null
}

/**
 * Metadata for text file extractions.
 */
export interface TextMetadata {
  format: TextFormat
  sizeTier: TextSizeTier
  injectionStrategy: InjectionStrategy
  totalLines: number
  totalBytes: number
  encoding: string
  sections: TextSection[]
  /** Format-specific structure (null for plain text) */
  structure: MarkdownStructure | JsonStructure | CsvStructure | CodeStructure | null
}

/**
 * Metadata for Word document extractions.
 */
export interface WordMetadata {
  /** Document format: "docx" (Open XML) or "doc" (legacy binary) */
  format: "docx" | "doc"
  /** Size tier based on extracted content */
  sizeTier: TextSizeTier
  /** How content should be injected into AI context */
  injectionStrategy: InjectionStrategy
  /** Page count from document properties (null if not available) */
  pageCount: number | null
  /** Total word count */
  wordCount: number
  /** Total character count */
  characterCount: number
  /** Document author from properties (null if not available) */
  author: string | null
  /** Document creation date from properties (null if not available) */
  createdAt: string | null
  /** Document last modified date from properties (null if not available) */
  modifiedAt: string | null
  /** Number of embedded images processed */
  embeddedImageCount: number
  /** Section structure for navigation (same format as text files) */
  sections: TextSection[]
}

/**
 * Sheet info within an Excel workbook.
 */
export interface ExcelSheetInfo {
  name: string
  rows: number
  columns: number
  headers: string[]
  columnTypes: string[]
  sampleRows: string[][]
}

/**
 * Chart info within an Excel workbook.
 */
export interface ExcelChartInfo {
  sheetName: string
  type: string | null
  title: string | null
  description: string
}

/**
 * Metadata for Excel workbook extractions.
 */
export interface ExcelMetadata {
  /** Document format: "xlsx" (Open XML) or "xls" (legacy binary) */
  format: "xlsx" | "xls"
  /** Size tier based on total cells */
  sizeTier: TextSizeTier
  /** How content should be injected into AI context */
  injectionStrategy: InjectionStrategy
  /** Total number of sheets */
  totalSheets: number
  /** Total rows across all sheets */
  totalRows: number
  /** Total cells across all sheets */
  totalCells: number
  /** Workbook author from properties (null if not available) */
  author: string | null
  /** Workbook creation date from properties (null if not available) */
  createdAt: string | null
  /** Workbook last modified date from properties (null if not available) */
  modifiedAt: string | null
  /** Per-sheet info */
  sheets: ExcelSheetInfo[]
  /** Chart info */
  charts: ExcelChartInfo[]
}

/**
 * Extracted content from an attachment (images, documents, etc.).
 * Created by image captioning pipeline for AI agent context.
 */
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

/**
 * Cached metadata for a URL found in a message.
 * Fetched server-side by background worker.
 */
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

/**
 * A referenced memo's card content, carried on the message payload that cites
 * it so the embed card renders complete on its first frame — no per-card fetch
 * anywhere in the stream, and therefore no content that changes without an
 * underlying change (`memo:updated` is the only thing that may move it).
 *
 * Only what the card draws. The memo's substance (abstract, key points, source
 * messages) stays behind the access-checked detail endpoint, which is what the
 * card's click opens.
 */
export interface MemoEmbedSummary {
  memoId: string
  title: string
  knowledgeType: KnowledgeType
  memoType: MemoType
  tags: string[]
  updatedAt: string
  /**
   * Monotonic card-content version (`memos.version`), bumped on every
   * card-field update. The client's newer-wins guard orders on it absolutely —
   * `updatedAt` is ms-precision and can tie. Optional only for summaries
   * stored before it shipped (IDB rows, sync-log replays); comparisons fall
   * back to `updatedAt` when either side lacks it.
   */
  version?: number
}

/**
 * Lightweight link preview info included in message event payloads.
 * Contains what's needed for display; full data fetched on-demand if needed.
 */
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
  /**
   * Resolved, access-tiered in-app link data (message/stream/memo), populated
   * per-viewer when a message is assembled for a specific user (the history /
   * catch-up REST fetch, which carries a `userId`). When present, the in-app
   * preview card renders synchronously without a second permission-checked
   * round-trip, so it never flashes a skeleton or reserves a fixed footprint.
   * Absent on the shared live broadcast, where there is no single viewer to
   * resolve against — there the card falls back to an async per-viewer resolve.
   */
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
  /** Account login the app is installed on — an org OR a personal user (INV-10). */
  accountLogin: string | null
  installationId: string | null
  accountType: "Organization" | "User" | null
  repositorySelection: "all" | "selected" | null
  /**
   * GitHub's own settings page for this installation — where repository access is
   * granted. The grant lives on GitHub (changing it needs a user-to-server token
   * Threa never holds), so reconfiguring is a deep link, not an API call. Null
   * when the installation id or account type is unknown.
   */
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
  /** The `{workspace}` slug segment in `linear.app/{workspace}/...` URLs. Used to gate preview URL matching. */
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

/**
 * Rich preview for an embeddable video link (YouTube/Vimeo/Loom/Twitch).
 * `embedUrl` is reconstructed server-side from the parsed `videoId` against a
 * trusted per-provider origin, so it is safe to hand to an `<iframe src>` — it
 * is never taken from the provider's oEmbed HTML. `aspectRatio` is width/height
 * (defaults to 16/9 when the provider gives no dimensions) and lets the card
 * reserve a fixed box up front (INV-21). Twitch embeds still need a `parent`
 * query param matching the host, which the frontend appends at play time.
 */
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

/**
 * Linear workflow state. `type` is the canonical state kind (triage, backlog, unstarted,
 * started, completed, canceled) — render state badges via `color` (hex without `#`) so
 * workspace-specific state colors round-trip correctly.
 */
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

/** Access tiers for in-app link previews, resolved per-viewer at render time. */
export type InAppLinkAccessTier = "full" | "private" | "cross_workspace"

/**
 * Resolved in-app message link data returned by the permission-checked resolve endpoint.
 * Content fields are only populated for the "full" access tier.
 */
export interface MessageLinkPreviewData {
  kind: "message"
  accessTier: InAppLinkAccessTier
  /** Author display name (full tier only) */
  authorName?: string
  /** Author avatar URL path (full tier only) */
  authorAvatarUrl?: string
  /** Truncated message content (full tier only) */
  contentPreview?: string
  /** Stream display name (full tier only) */
  streamName?: string
  /** Source stream type — lets the chip phrase "in #channel" vs "to {peer}" (full tier only) */
  streamType?: StreamType
  /** DM recipient (the non-author participant) display name (full tier, DMs only) */
  recipientName?: string
  /**
   * Author identity, so the chip can render the author's avatar live from the
   * workspace store (reactive to avatar changes) rather than the point-in-time
   * `authorAvatarUrl` snapshot. Full tier only.
   */
  authorId?: string
  authorType?: AuthorType
  /** Whether the target message has been deleted */
  deleted?: boolean
}

/**
 * Resolved in-app stream link data. Content fields are only populated for the
 * "full" access tier; a viewer without access sees just the tier.
 */
export interface StreamLinkPreviewData {
  kind: "stream"
  accessTier: InAppLinkAccessTier
  /** Resolved stream display label (full tier only) */
  streamName?: string
  /** Stream type — channel / scratchpad / dm (full tier only) */
  streamType?: StreamType
  /** Visibility — public / private (full tier only) */
  visibility?: Visibility
  /** Markdown projection of the stream description (full tier only) */
  description?: string
}

/**
 * Resolved in-app memo link data. Content fields are only populated for the
 * "full" access tier.
 */
export interface MemoLinkPreviewData {
  kind: "memo"
  accessTier: InAppLinkAccessTier
  /** Memo title (full tier only) */
  title?: string
  /** Memo abstract (full tier only) */
  abstract?: string
  /** Knowledge type of the memo (full tier only) */
  knowledgeType?: KnowledgeType
  /** Source stream display label the memo was captured from (full tier only) */
  sourceStreamName?: string
}

/**
 * Resolved in-app conversation link data. A conversation carries its own title
 * (`topicSummary`) and rolling prose `summary`, so the card renders from that
 * metadata rather than a raw message body. Content fields are only populated for
 * the "full" access tier.
 */
export interface ConversationLinkPreviewData {
  kind: "conversation"
  accessTier: InAppLinkAccessTier
  /** Anchor stream id used for live effective-title resolution (full tier only). */
  streamId?: string
  /** LLM-generated 2–5 word title (full tier only) */
  topicSummary?: string
  /** Rolling prose summary of the conversation (full tier only) */
  summary?: string
  /** active / stalled / resolved (full tier only) */
  status?: ConversationStatus
  /** Count of primary-membership messages (full tier only) */
  messageCount?: number
  /**
   * Distinct participant (author) ids (full set), so the card renders their
   * avatars live from the workspace store; the card caps how many it shows and
   * rolls the rest into a "+N". Full tier only.
   */
  participantIds?: string[]
  /** Anchor stream display label the conversation lives in (full tier only) */
  streamName?: string
  /** Anchor stream type — channel / scratchpad / dm (full tier only) */
  streamType?: StreamType
}

/**
 * Resolved in-app delegation link data. A delegation carries its own title and
 * lifecycle status, so the card renders from that metadata; `createdEventId`
 * lets the whole card deep-link to the delegation card row in its stream.
 * Content fields are only populated for the "full" access tier.
 */
export interface DelegationLinkPreviewData {
  kind: "delegation"
  accessTier: InAppLinkAccessTier
  /** The delegation id, so the card can build the canonical link (full tier only). */
  delegationId?: string
  /** Delegation title (full tier only) */
  title?: string
  /** open / claimed / running / completed / failed / cancelled / expired (full tier only) */
  status?: DelegationStatus
  /** Human-readable label of the claiming local agent, when claimed (full tier only) */
  claimedByLabel?: string | null
  /** Source stream the delegation lives in, for the "in #stream" line (full tier only) */
  streamId?: string
  /** Source stream's type, so the card picks the right glyph (full tier only) */
  streamType?: StreamType
  /** The `delegation:created` timeline event id, for deep-linking the card (full tier only) */
  createdEventId?: string | null
}

/**
 * Discriminated union returned by the permission-checked in-app link resolve
 * endpoint. The `kind` mirrors the link preview's in-app content type.
 */
export type InAppLinkPreviewData =
  | MessageLinkPreviewData
  | StreamLinkPreviewData
  | MemoLinkPreviewData
  | ConversationLinkPreviewData
  | DelegationLinkPreviewData
