import { z } from "zod"
import type { Request, Response } from "express"
import type { Pool, PoolClient } from "pg"
import type { Server } from "socket.io"
import type { SearchService } from "../search"
import { setAuditSubjects } from "../access-log"
import { serializeSearchResult, resolveUserAccessibleStreamIds, SearchRepository } from "../search"
import { BotChannelAccessRepository, type BotChannelService } from "../api-keys"
import { MessageRepository, type CreateMessageParams, type EventService, type Message } from "../messaging"
import {
  resolveDeliveryVerdict,
  TrustTiers,
  type DeliveryVerdict,
  type ExternalContextHandle,
} from "@threahq/agent-runtime"
import {
  StreamRepository,
  StreamEventRepository,
  StreamMemberRepository,
  getEffectiveDisplayName,
  assertStreamWritable,
  assertViewerStreamWritable,
  resolveLockedStreamAuthorities,
  type Stream,
  type DisplayNameContext,
  type StreamService,
} from "../streams"
import { PeoplePurposes, UserRepository } from "../workspaces"
import {
  ConversationRepository,
  type Conversation,
  type Memo,
  type MemoAudience,
  type MemoExplorerService,
  type MemoExplorerDetail,
  type MemoExplorerResult,
  type PreparedRecall,
} from "@threahq/memory"
import { ConversationBoardRepository, ConversationService } from "../conversations"
import {
  E2eStreamActorsRepository,
  E2eStreamsRepository,
  StreamE2eKeyWrapsRepository,
  resolveSealingContext,
} from "../e2e-streams"
import { UserE2eKeysRepository } from "../user-e2e-keys"
import { isSandboxStreamReadable, recordSandboxReads, sandboxReadableStreamIds } from "../sandboxes"
import { failSessionWithLifecycleInTransaction, PersonaRepository } from "../agents"
import {
  AttachmentExtractionRepository,
  AttachmentRepository,
  buildContentDisposition,
  buildUploadParams,
  parseE2eUploadFlag,
  maxReservableSizeBytes,
  type Attachment,
  type ClaimRefusal,
  type CompleteMultipartUploadResult,
  type AttachmentExtraction,
  type AttachmentWithExtraction,
  type AttachmentService,
  toAttachmentSummary,
} from "../attachments"
import type { LabelService, LabelAssignmentService } from "../labels"
import { FeatureFlagService } from "../feature-flags"
import { BotRepository, serializeBot, type Bot } from "./bot-repository"
import {
  AgentSessionStatuses,
  AttachmentSafetyStatuses,
  AuthorTypes,
  LabelActorTypes,
  type Label,
  type LabelActor,
  type LabelAssignment,
  BotInvocationCapabilities,
  BotInvocationTriggers,
  MemoryModes,
  StreamTypes,
  E2E_PLACEHOLDER_CONTENT_MARKDOWN,
  ATTACHMENT_SINGLE_REQUEST_MAX_BYTES,
  THREA_CALLBACK_TOKEN_HEADER,
  sentViaApiKey,
  signUploadPartsSchema,
  type AuthorType,
  type JSONContent,
  type SealedTurnContext,
} from "@threahq/types"
import {
  BotRuntimeService,
  BotRuntimeInstanceRepository,
  RuntimeE2eKeysRepository,
  assertManifestAllows,
  type BotInvocation,
  type BotRuntimeSessionLink,
  type BotRuntimeWriteOps,
} from "../bot-runtimes"
import {
  insertCommandCompletedEvent,
  insertCommandFailedEvent,
  insertCommandProgressEvent,
  parseRuntimeCommandInvocationMetadata,
} from "../commands"
import { HttpError, isUniqueViolation } from "@threahq/backend-common"
import { invocationClaimNotFound, invocationInputStale } from "./errors"
import { validateRequest } from "../../lib/validation"
import {
  EmojiUsageRepository,
  getEmojiList,
  listCustomEmojiEntries,
  normalizeMessage,
  requireRemovableShortcode,
  requireWorkspaceShortcode,
  toEmoji,
  type EmojiEntry,
} from "../emoji"
import { collectAttachmentReferenceIds, parseMarkdown } from "@threahq/prosemirror"
import { randomUUID } from "crypto"
import { attachmentId as generateAttachmentId, botId, eventId } from "../../lib/id"
import { withTransaction } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { logger } from "../../lib/logger"
import { setUntrustedContentHeaders } from "../../lib/untrusted-content"
import {
  AgentSessionRepository,
  hashCallbackToken,
  assertSessionRunning,
  assertSessionRunningOrCompleted,
  assertSessionRunningOrFailed,
  verifyCallbackToken,
  assertReplyKeyGeneration,
  emitAgentActivityEnded,
  emitAgentActivityStarted,
  parentActivityTarget,
  type AgentSession,
  type AgentSessionStep,
  type ParentActivityTarget,
} from "../agents"
import { buildSealedTurnContext, selectCoveringKeyId } from "./sealed-turn-context"
import { authorizeSealedCallback, emitBotSealedProgress } from "./sealed-callbacks"
import { resolvePublicMessageSlots } from "./message-slots"
import { encodeCursor, decodeCursor } from "./cursor"
import { serializeTraceStep, synthesizeReplyOnlyBotTrace } from "./trace-steps"
import { createBotRuntimeWriteOps } from "./runtime-write-ops"
import { listMyBotsSchema } from "./schemas"
import { apiKeyPrincipal } from "./principal"
import type {
  WireStream,
  WireMessage,
  WireSealedMessage,
  WireStreamE2eKeyWraps,
  WireConversation,
  WireSearchResult,
  WireUser,
  WireEmoji,
  WireMember,
  WirePrincipal,
  WireMemoSearchResult,
  WireMemoRecall,
  WireMemoDetail,
  WireAttachmentSearchResult,
  WireAttachmentDetails,
  WireAttachmentUrl,
  WireAttachmentUpload,
  WireLabel,
  WireLabelAssignment,
  WireSlotMap,
} from "./routes"
import { sealedEnvelopeSchema } from "./routes"
import { API_VERSIONS, CURRENT_API_VERSION } from "./versions"
import {
  publicSearchSchema,
  startAttachmentUploadSchema,
  listStreamsSchema,
  listMessagesSchema,
  listConversationsSchema,
  listConversationMessagesSchema,
  sendMessageSchema,
  updateMessageSchema,
  messageReactionParamsSchema,
  updateStreamSchema,
  listMembersSchema,
  listUsersSchema,
  listEmojisSchema,
  listMyMostUsedEmojisSchema,
  searchMemosSchema,
  recallMemosSchema,
  searchAttachmentsSchema,
  findMessagesByMetadataSchema,
  upsertPresenceSchema,
  createRuntimeSessionSchema,
  renameRuntimeSessionSchema,
  rebindRuntimeSessionSchema,
  endRuntimeSessionSchema,
  briefRuntimeSessionSchema,
  claimInvocationSchema,
  adoptRuntimeRunSchema,
  renewInvocationClaimSchema,
  completeInvocationSchema,
  failInvocationSchema,
  reportInvocationProgressSchema,
  recordInvocationStepSchema,
  recordSealedInvocationStepSchema,
  startSealedInvocationStepSchema,
  sendInvocationMessageSchema,
  sendSealedInvocationMessageSchema,
  completeSealedInvocationSchema,
  provisionSessionKeyWrapsSchema,
  createLabelSchema,
  updateLabelSchema,
  assignLabelByNameSchema,
  unassignLabelByNameSchema,
  labelIdParamSchema,
} from "./schemas"

// Same opaque placeholder the enclave reply path and the user-send path store for
// E2E rows (INV-E1: the canonical payload is the ciphertext; plaintext consumers
// see this). Mirrors the local const in the enclave session-handlers.
const E2E_PLACEHOLDER_CONTENT_JSON: JSONContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: E2E_PLACEHOLDER_CONTENT_MARKDOWN }] }],
}

function serializeStream(stream: Stream, archived: boolean, context?: DisplayNameContext): WireStream {
  const effective = getEffectiveDisplayName(stream, context)
  const displayName = stream.type === "channel" ? `#${effective.displayName}` : effective.displayName
  const anchorId = stream.parentAnchorId

  return {
    id: stream.id,
    type: stream.type,
    displayName,
    ...(stream.slug != null && { slug: stream.slug }),
    ...(stream.description != null && { description: stream.description }),
    visibility: stream.visibility,
    memoryMode: stream.memoryMode ?? MemoryModes.AUTO,
    ...(stream.parentStreamId != null && { parentStreamId: stream.parentStreamId }),
    ...(stream.rootStreamId != null && { rootStreamId: stream.rootStreamId }),
    ...(anchorId != null && { anchorId }),
    ...(stream.e2eEnabled === true && { e2eEnabled: true }),
    createdAt: stream.createdAt.toISOString(),
    ...(stream.archivedAt != null && { archivedAt: stream.archivedAt.toISOString() }),
    ...(archived && { archived: true as const }),
  }
}

/**
 * The legacy v1 envelope: a per-message key fanned out to a recipient list,
 * carrying its own inline ciphertext. Structurally disjoint from v2, which
 * names an SSK generation and no recipients — the same shape test the web
 * client routes on.
 */
function isFanoutEnvelope(envelope: unknown): boolean {
  return (
    typeof envelope === "object" &&
    envelope !== null &&
    Array.isArray((envelope as { recipients?: unknown }).recipients)
  )
}

/**
 * The sealed body of an E2E message, or undefined for a plaintext row.
 *
 * `sealed` describes the v2 (per-stream key) envelope only. A v1 fan-out row —
 * the pre-SSK shape, still readable by the web client — ships as the
 * placeholder alone rather than as a body no documented schema covers.
 *
 * Any other row with ciphertext is corruption, not a shape this API can serve:
 * the two columns are written together on every sealed path and no DB
 * constraint enforces both-or-neither, and decrypting needs the generation and
 * IV the envelope names, so a caller handed ciphertext alone could never open
 * it. Fail loudly rather than return a permanently unreadable body (INV-11).
 */
function parseSealedMessage(message: {
  id: string
  ciphertext?: Buffer | null
  envelope?: unknown
}): WireSealedMessage | undefined {
  if (message.ciphertext == null) return undefined
  const envelope = sealedEnvelopeSchema.safeParse(message.envelope)
  if (envelope.success) {
    return { ciphertext: message.ciphertext.toString("base64"), envelope: envelope.data }
  }
  if (isFanoutEnvelope(message.envelope)) return undefined
  throw new HttpError(`Message ${message.id} has ciphertext but no usable envelope`, {
    status: 500,
    code: "E2E_MESSAGE_ENVELOPE_INVALID",
  })
}

function serializeMessage(
  message: {
    id: string
    streamId: string
    sequence: bigint
    authorId: string
    authorType: AuthorType
    contentMarkdown: string
    replyCount: number
    clientMessageId?: string | null
    sentVia?: string | null
    metadata?: Record<string, string>
    revision: number
    editedAt: Date | null
    createdAt: Date
    ciphertext?: Buffer | null
    envelope?: unknown
  },
  opts?: { authorDisplayName?: string | null; threadStreamId?: string | null; attachments?: Attachment[] }
): WireMessage {
  // An E2E row carries the real body as ciphertext; `content` is the stored
  // placeholder. Both ship, so a caller with no key still reads the timeline
  // shape and a caller with one decrypts without a second request.
  const sealed = parseSealedMessage(message)
  return {
    id: message.id,
    streamId: message.streamId,
    sequence: message.sequence.toString(),
    authorId: message.authorId,
    authorType: message.authorType,
    ...(opts?.authorDisplayName != null && { authorDisplayName: opts.authorDisplayName }),
    content: message.contentMarkdown,
    replyCount: message.replyCount,
    ...(opts?.threadStreamId != null && { threadStreamId: opts.threadStreamId }),
    ...(message.clientMessageId != null && { clientMessageId: message.clientMessageId }),
    ...(message.sentVia != null && { sentVia: message.sentVia }),
    // Always present (possibly empty) so consumers can rely on the shape.
    metadata: message.metadata ?? {},
    ...(opts?.attachments &&
      opts.attachments.length > 0 && { attachments: opts.attachments.map((a) => toAttachmentSummary(a)) }),
    revision: message.revision,
    ...(message.editedAt != null && { editedAt: message.editedAt.toISOString() }),
    createdAt: message.createdAt.toISOString(),
    ...(sealed != null && { sealed }),
  }
}

export type KeyMessageBody = Pick<
  CreateMessageParams,
  "contentJson" | "contentMarkdown" | "attachmentIds" | "ciphertext" | "envelope" | "e2eVersion"
>

/** A plaintext public-API body: normalized markdown, its contentJson, and the inline attachments it references. */
export function plaintextMessageBody(content: string): KeyMessageBody {
  const contentMarkdown = normalizeMessage(content)
  const contentJson = parseMarkdown(contentMarkdown, undefined, toEmoji)
  // Derive inline `attachment:` ids from the parsed contentJson so the
  // create-time access gate runs and the attachment_references projection
  // gets written. Public-API senders can post markdown like `[Image
  // #1](attachment:att_x)`; without this they'd persist a message that
  // references an attachment without ever validating read access. The
  // schema doesn't accept fresh-upload ids today, so this list IS the
  // full set.
  const attachmentIds = collectAttachmentReferenceIds(contentJson)
  return { contentJson, contentMarkdown, attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined }
}

/**
 * Create a message as the key's principal: user keys as the user, bot keys as
 * the bot entity; both record the key in sentVia. A retry with the same
 * `clientMessageId` on the same stream returns the first message.
 */
export async function createMessageAsKey(
  { pool, eventService }: { pool: Pool; eventService: EventService },
  req: Request,
  params: { streamId: string; body: KeyMessageBody } & Pick<
    CreateMessageParams,
    "clientMessageId" | "metadata" | "conversation"
  >
): Promise<{ message: Message; data: WireMessage; conversationId?: string }> {
  const workspaceId = req.workspaceId!
  const { streamId, body, ...rest } = params

  if (req.userApiKey) {
    const user = req.user!
    const { message, conversationId } = await eventService.createMessageForPrincipalReturningConversation(
      { kind: "user", userId: user.id },
      {
        workspaceId,
        streamId,
        authorId: user.id,
        authorType: AuthorTypes.USER,
        ...body,
        ...rest,
        sentVia: sentViaApiKey(req.userApiKey.id),
      }
    )
    return { message, data: serializeMessage(message, { authorDisplayName: user.name }), conversationId }
  }

  if (req.botApiKey) {
    const bot = await BotRepository.findById(pool, workspaceId, req.botApiKey.botId)
    if (!bot || bot.archivedAt) {
      throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
    }

    // Stamp the message with the bot's running session so it deep-links to
    // the trace (parity with the enclave path). Bot invocations register the
    // session on `responseStreamId` under `personaId = bot.id` — a plaintext
    // send with no active invocation stays unstamped (bots CAN post without a
    // claim). Known limitation: if a prior invocation's session sticks at
    // status='running' (missed terminal event), a later unrelated plaintext
    // send by the same bot on this stream mis-stamps to that stale session.
    const runningSession = await AgentSessionRepository.findRunningByStream(pool, workspaceId, streamId, bot.id)

    const { message, conversationId } = await eventService.createMessageForPrincipalReturningConversation(
      { kind: "bot", botId: bot.id },
      {
        workspaceId,
        streamId,
        authorId: bot.id,
        authorType: AuthorTypes.BOT,
        ...body,
        ...rest,
        sentVia: sentViaApiKey(req.botApiKey.id),
        sessionId: runningSession?.id,
      }
    )
    return { message, data: serializeMessage(message, { authorDisplayName: bot.name }), conversationId }
  }

  throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
}

function serializeConversation(
  conversation: Conversation,
  stream: Stream | undefined,
  archived: boolean
): WireConversation {
  const rootStreamId = stream?.rootStreamId ?? stream?.id ?? conversation.streamId
  let topicSummary = conversation.topicSummary
  if (stream?.type === StreamTypes.SCRATCHPAD) {
    topicSummary = stream.e2eEnabled ? null : stream.displayName
  }
  return {
    id: conversation.id,
    streamId: conversation.streamId,
    rootStreamId,
    topicSummary,
    summary: conversation.summary,
    status: conversation.status,
    messageCount: conversation.messageIds.length,
    participantIds: conversation.participantIds,
    lastActivityAt: conversation.lastActivityAt.toISOString(),
    createdAt: conversation.createdAt.toISOString(),
    updatedAt: conversation.updatedAt.toISOString(),
    ...(archived && { archived: true as const }),
  }
}

/**
 * Map each conversation's anchor stream to its effective root
 * (`COALESCE(root_stream_id, id)`, INV-62) for the wire `rootStreamId`.
 */
async function resolveConversationStreams(
  pool: Pool,
  workspaceId: string,
  conversations: Conversation[]
): Promise<Map<string, Stream>> {
  const streamIds = [...new Set(conversations.map((c) => c.streamId))]
  if (streamIds.length === 0) return new Map()
  const streams = await StreamRepository.findByIds(pool, workspaceId, streamIds)
  return new Map(streams.map((stream) => [stream.id, stream]))
}

function serializeInvocationClaim(invocation: BotInvocation, bot: Pick<Bot, "slug"> | null) {
  return {
    id: invocation.id,
    workspaceId: invocation.workspaceId,
    rootStreamId: invocation.rootStreamId,
    activeStreamId: invocation.activeStreamId,
    sourceMessageId: invocation.sourceMessageId,
    responseStreamId: invocation.responseStreamId,
    actor: { type: "bot" as const, id: invocation.actorId, slug: bot?.slug ?? "" },
    trigger: invocation.trigger,
    requiredCapability: invocation.requiredCapability,
    promptMarkdown: invocation.promptMarkdown,
    sourceRevision: invocation.sourceMessageRevision,
    authorUserId: invocation.authorUserId,
    mentionedActorSlugs: invocation.mentionedActorSlugs,
    claimToken: invocation.claimToken!,
    claimExpiresAt: invocation.claimExpiresAt!.toISOString(),
    runtimeSessionId: invocation.targetRuntimeSessionId,
    metadata: invocation.metadata,
  }
}

// Label domain dates are already ISO strings on the wire shape; the only
// translation is exposing the actor with explicit `actorType`/`actorId` field
// names (the persisted column carries the actor id under the legacy `userId`).
function serializeLabel(label: Label): WireLabel {
  return {
    id: label.id,
    workspaceId: label.workspaceId,
    creatorActorType: label.creatorActorType,
    creatorActorId: label.creatorUserId,
    name: label.name,
    slug: label.slug,
    color: label.color,
    emoji: label.emoji,
    description: label.description,
    createdAt: label.createdAt,
    updatedAt: label.updatedAt,
    archivedAt: label.archivedAt,
  }
}

function serializeLabelAssignment(assignment: LabelAssignment): WireLabelAssignment {
  return {
    labelId: assignment.labelId,
    resourceType: assignment.resourceType,
    resourceId: assignment.resourceId,
    actorType: assignment.actorType,
    actorId: assignment.userId,
    workspaceId: assignment.workspaceId,
    assignedAt: assignment.assignedAt,
  }
}

/**
 * The label actor behind the request: the owning user for a user-scoped key, or
 * the bot for a bot-scoped key. Labels created/applied this way are attributed
 * to that actor (a shared bot has no owning user, so it can't be reduced to a
 * UserId — INV-50).
 */
/**
 * The user who owns labels for this request. A user key owns its own labels; a
 * personal bot key (the Pi-remote path) owns labels *for its owner* — a bot
 * never owns labels itself, so the human always sees what the bot tags, and a
 * personal bot can only ever label for its owner (it has no way to name anyone
 * else). Mirrors the runtime-session flow, which likewise requires a personal
 * bot and acts as `ownerUserId`. Shared bots have no owner, so they can't apply
 * labels.
 */
async function resolveLabelActor(req: Request, pool: Pool): Promise<LabelActor> {
  if (req.userApiKey) return { type: LabelActorTypes.USER, id: req.user!.id }
  if (req.botApiKey) {
    const bot = await BotRepository.findById(pool, req.workspaceId!, req.botApiKey.botId)
    if (!bot || bot.archivedAt) throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
    if (bot.type !== "personal") {
      throw new HttpError("A personal bot is required to manage labels", {
        status: 400,
        code: "PERSONAL_BOT_REQUIRED",
      })
    }
    return { type: LabelActorTypes.USER, id: bot.ownerUserId }
  }
  throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
}

export { serializeBot } from "./bot-repository"

type EmojiTypeFilter = z.infer<typeof listEmojisSchema>["type"]

const stripEmojiColons = (value: string) => value.replace(/^:|:$/g, "")

const byShortcode = (a: EmojiEntry, b: EmojiEntry) => (a.shortcode < b.shortcode ? -1 : 1)

function serializeEmoji(entry: EmojiEntry): WireEmoji {
  return {
    shortcode: `:${entry.shortcode}:`,
    type: entry.type,
    ...(entry.type === "native" && { emoji: entry.emoji }),
    aliases: entry.aliases.filter((alias) => alias !== entry.shortcode).map((alias) => `:${alias}:`),
    ...(entry.imageUrl && { imageUrl: entry.imageUrl }),
  }
}

function serializeUser(user: {
  id: string
  name: string
  slug: string
  email: string | null
  avatarUrl: string | null
  role: string
}): WireUser {
  return {
    id: user.id,
    name: user.name,
    slug: user.slug,
    ...(user.email != null && { email: user.email }),
    ...(user.avatarUrl != null && { avatarUrl: user.avatarUrl }),
    role: user.role,
  }
}

function normalizeMemoSearchMode(query: string, exact?: boolean): { query: string; exact: boolean } {
  const trimmed = query.trim()

  const isQuoted = trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')
  const unquoted = isQuoted ? trimmed.slice(1, -1).trim() : trimmed

  if (exact) {
    return { query: unquoted, exact: unquoted.length > 0 }
  }

  if (!isQuoted) {
    return { query: trimmed, exact: false }
  }

  return { query: unquoted, exact: unquoted.length > 0 }
}

function serializeMemo({
  cardVersion: _cardVersion,
  sourceStreamIds: _sourceStreamIds,
  requiresBrowse: _requiresBrowse,
  sharedRootStreamId: _sharedRootStreamId,
  ...memo
}: Memo) {
  return {
    ...memo,
    createdAt: memo.createdAt.toISOString(),
    updatedAt: memo.updatedAt.toISOString(),
    archivedAt: memo.archivedAt?.toISOString() ?? null,
    earliestSourceAt: memo.earliestSourceAt?.toISOString() ?? null,
    latestSourceAt: memo.latestSourceAt?.toISOString() ?? null,
  }
}

function serializeMemoSearchResult(result: MemoExplorerResult): WireMemoSearchResult {
  return {
    memo: serializeMemo(result.memo),
    distance: result.distance,
    sourceStream: result.sourceStream,
    rootStream: result.rootStream,
  }
}

function serializeMemoDetail(detail: MemoExplorerDetail): WireMemoDetail {
  return {
    ...serializeMemoSearchResult(detail),
    successorMemoId: detail.successorMemoId,
    capturedByPersonaName: detail.capturedByPersonaName,
    sourceMessages: detail.sourceMessages.map((message) => ({
      ...message,
      createdAt: message.createdAt.toISOString(),
    })),
  }
}

function serializeAttachmentSearchResult(result: AttachmentWithExtraction): WireAttachmentSearchResult {
  return {
    id: result.id,
    filename: result.filename,
    mimeType: result.mimeType,
    contentType: result.extraction?.contentType ?? null,
    summary: result.extraction?.summary ?? null,
    ...(result.streamId != null && { streamId: result.streamId }),
    ...(result.messageId != null && { messageId: result.messageId }),
    createdAt: result.createdAt.toISOString(),
  }
}

function serializeAttachmentUpload(attachment: Attachment): WireAttachmentUpload {
  return {
    id: attachment.id,
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
    processingStatus: attachment.processingStatus,
    createdAt: attachment.createdAt.toISOString(),
  }
}

function serializeAttachmentDetail(
  attachment: Attachment,
  extraction: AttachmentExtraction | null
): WireAttachmentDetails {
  return {
    id: attachment.id,
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
    processingStatus: attachment.processingStatus,
    createdAt: attachment.createdAt.toISOString(),
    extraction: extraction
      ? {
          contentType: extraction.contentType,
          summary: extraction.summary,
          fullText: extraction.fullText,
          structuredData: extraction.structuredData,
          ...(extraction.pdfMetadata != null && { pdfMetadata: extraction.pdfMetadata }),
          ...(extraction.textMetadata != null && { textMetadata: extraction.textMetadata }),
          ...(extraction.wordMetadata != null && { wordMetadata: extraction.wordMetadata }),
          ...(extraction.excelMetadata != null && { excelMetadata: extraction.excelMetadata }),
        }
      : null,
  }
}

/**
 * Batch-fetch parent streams for threads that need display name context.
 * Only fetches when there are unnamed threads in the result set.
 */
async function resolveParentStreams(pool: Pool, workspaceId: string, streams: Stream[]): Promise<Map<string, Stream>> {
  const parentIds = [
    ...new Set(
      streams
        .filter((s) => s.type === "thread" && s.displayName === null && s.parentStreamId)
        .map((s) => s.parentStreamId!)
    ),
  ]
  if (parentIds.length === 0) return new Map()
  const parents = await StreamRepository.findByIds(pool, workspaceId, parentIds)
  return new Map(parents.map((p) => [p.id, p]))
}

async function resolveAuthorDisplayNames(
  pool: Pool,
  workspaceId: string,
  messages: { authorId: string; authorType: string }[]
): Promise<Map<string, string>> {
  const nameMap = new Map<string, string>()
  const byType = { user: new Set<string>(), bot: new Set<string>(), persona: new Set<string>() }

  for (const m of messages) {
    if (m.authorType === "user") byType.user.add(m.authorId)
    else if (m.authorType === "bot") byType.bot.add(m.authorId)
    else if (m.authorType === "persona") byType.persona.add(m.authorId)
    // System messages have no display name; clients format from authorType.
  }

  const fetches: Promise<void>[] = []

  if (byType.user.size > 0) {
    fetches.push(
      UserRepository.findByIds(pool, workspaceId, [...byType.user]).then((users) => {
        for (const u of users) nameMap.set(u.id, u.name)
      })
    )
  }
  if (byType.bot.size > 0) {
    fetches.push(
      BotRepository.findByIds(pool, workspaceId, [...byType.bot]).then((bots) => {
        for (const b of bots) nameMap.set(b.id, b.name)
      })
    )
  }
  if (byType.persona.size > 0) {
    fetches.push(
      PersonaRepository.findByIds(pool, workspaceId, [...byType.persona]).then((personas) => {
        for (const p of personas) nameMap.set(p.id, p.name)
      })
    )
  }

  await Promise.all(fetches)
  return nameMap
}

/** Mirrors the enclave assignment's history cap (`MAX_HISTORY_MESSAGES`, enclave claim-service). */
const CLAIM_CONTEXT_MAX_MESSAGES = 30

/**
 * Hydrate the inline context handle for a freshly claimed invocation (N-4):
 * the last messages preceding the trigger, from the invocation's own stream,
 * oldest → newest. The trigger itself already travels as `promptMarkdown`.
 *
 * Scoping is per-location (INV-62): the invocation's location is the grant —
 * an agent's access derives from WHERE it was invoked, and every surface's
 * access spec includes the surface itself. So no `stream_members` or
 * bot-channel-grant filter applies here: either would silently drop thread
 * context (threads carry no membership of their own; access resolves through
 * the root), and standing grants are the wrong axis anyway.
 *
 * Returns `undefined` when context is WITHHELD (stream not found in the workspace,
 * or any non-plaintext verdict — plaintext history never leaves the enclave/
 * sealed path). An empty conversation instead yields an explicit empty inline
 * handle, so the runner can tell "nothing came before" from "context unavailable".
 *
 * The `verdict` is resolved once by the caller and shared with the sealed branch
 * so the two can't disagree; the plaintext self-guard here is kept as
 * defense-in-depth (a future caller must still never leak plaintext into a sealed
 * stream).
 */
async function buildClaimContext(
  pool: Pool,
  invocation: { workspaceId: string; activeStreamId: string; sourceMessageId: string; actorId: string },
  verdict: DeliveryVerdict
): Promise<ExternalContextHandle | undefined> {
  if (verdict.delivery !== "plaintext") return undefined
  const stream = await StreamRepository.findById(pool, invocation.workspaceId, invocation.activeStreamId)
  if (!stream) return undefined

  const surrounding = await MessageRepository.findSurrounding(
    pool,
    invocation.workspaceId,
    invocation.sourceMessageId,
    invocation.activeStreamId,
    CLAIM_CONTEXT_MAX_MESSAGES,
    0
  )
  const prior = surrounding.filter((m) => m.id !== invocation.sourceMessageId)
  const authorNames = await resolveAuthorDisplayNames(pool, invocation.workspaceId, prior)
  return {
    kind: "inline",
    messages: prior.map((m) => {
      const authorDisplayName = authorNames.get(m.authorId)
      return {
        messageId: m.id,
        // "assistant" = this runner's own prior replies; other bots and
        // personas are conversational input like any other participant.
        role: m.authorType === AuthorTypes.BOT && m.authorId === invocation.actorId ? "assistant" : "user",
        authorId: m.authorId,
        authorType: m.authorType,
        ...(authorDisplayName != null && { authorDisplayName }),
        contentMarkdown: m.contentMarkdown,
        createdAt: m.createdAt.toISOString(),
      }
    }),
  }
}

/**
 * Builds the sealed assignment for a claimed invocation when the delivery
 * verdict is `sealed` — the external analog of the enclave's
 * `buildEnclaveSessionAssignment`. The backend never decrypts: it ships the
 * SSK wraps addressed to the claiming bot's BIK plus the sealed history/prompt
 * ciphertext, and the bot opens them with its identity private key.
 *
 * Key material resolves against the root (`rootStreamId`): a thread shares the
 * root's SSK and carries no wraps of its own, and the root's `e2e_streams` row
 * is authoritative for `currentKeyGeneration` (a roll lands there). The
 * conversation window and trigger are read from the invocation's own
 * `activeStreamId`, mirroring `buildClaimContext` and the enclave claim.
 *
 * Throws (INV-11) rather than returning a context the bot can't open: the
 * claim gate (`BotInvocationRepository.claimOne`) already proved this instance's
 * BIK covers the prompt's and reply's generations, so a missing key id or a
 * coverage miss here is a revoke/rotation race between claim and build. Failing
 * loudly leaves the row claimed; its TTL hands it back to a still-qualifying
 * instance.
 */
async function buildSealedClaimContext(
  pool: Pool,
  invocation: BotInvocation,
  instanceId: string
): Promise<SealedTurnContext> {
  if (invocation.trigger === "runtime-origin")
    throw new HttpError("Runtime adoption has no sealed source", {
      status: 409,
      code: "ENCRYPTED_RUNTIME_ADOPTION_UNSUPPORTED",
    })
  const bikKeyIds = await RuntimeE2eKeysRepository.listEligibleKeyIdsForInstance(pool, {
    workspaceId: invocation.workspaceId,
    botId: invocation.actorId,
    instanceId,
    streamId: invocation.rootStreamId,
  })
  if (bikKeyIds.length === 0) {
    throw new HttpError("Claiming bot instance has no registered identity key", {
      status: 409,
      code: "BOT_IDENTITY_KEY_REQUIRED",
    })
  }
  const e2e = await E2eStreamsRepository.getByStreamId(pool, invocation.workspaceId, invocation.rootStreamId)
  if (!e2e) {
    throw new HttpError("Sealed claim targets a stream that is no longer E2E", {
      status: 409,
      code: "E2E_STREAM_GONE",
    })
  }
  const [wraps, trigger, surrounding] = await Promise.all([
    StreamE2eKeyWrapsRepository.listForStream(pool, invocation.workspaceId, invocation.rootStreamId),
    MessageRepository.findById(pool, invocation.workspaceId, invocation.sourceMessageId),
    MessageRepository.findSurrounding(
      pool,
      invocation.workspaceId,
      invocation.sourceMessageId,
      invocation.activeStreamId,
      CLAIM_CONTEXT_MAX_MESSAGES,
      0
    ),
  ])
  if (!trigger || trigger.deletedAt) {
    throw new HttpError("Sealed claim trigger message is gone", { status: 409, code: "TRIGGER_MESSAGE_GONE" })
  }
  const priorMessages = surrounding.filter((m) => m.id !== invocation.sourceMessageId)
  const triggerAuthorName = (await resolveAuthorDisplayNames(pool, invocation.workspaceId, [trigger])).get(
    trigger.authorId
  )
  const context = buildSealedTurnContext({
    e2e,
    bikKeyIds,
    wraps,
    trigger,
    triggerAuthorName,
    priorMessages,
    replySenderId: invocation.actorId,
    callbackToken: invocation.claimToken!,
  })
  if (!context) {
    throw new HttpError("Claiming bot key no longer covers the stream's key generations", {
      status: 409,
      code: "SEALED_KEY_COVERAGE_LOST",
    })
  }
  return context
}

/**
 * The minimal sealed material a session-control invocation needs to seal its ack
 * on an E2E scratchpad. Unlike {@link buildSealedClaimContext} there is no
 * trigger/history to open (the command name is cleartext dispatch metadata, not
 * a sealed message) — only the current-generation SSK wraps addressed to the
 * claiming bot's BIK plus the `reply` binding. Returns `undefined` when the bot
 * can't seal (no registered BIK, or no wrap for the current generation): the
 * harness then falls back to a silent close, so a key-race never wedges the
 * command.
 */
async function buildSessionControlSealedAck(
  pool: Pool,
  invocation: BotInvocation,
  instanceId: string
): Promise<
  | {
      wraps: { keyGeneration: number; wrapEnc: string; wrapCt: string }[]
      reply: { keyGeneration: number; senderId: string }
    }
  | undefined
> {
  const bikKeyIds = await RuntimeE2eKeysRepository.listEligibleKeyIdsForInstance(pool, {
    workspaceId: invocation.workspaceId,
    botId: invocation.actorId,
    instanceId,
    streamId: invocation.rootStreamId,
  })
  if (bikKeyIds.length === 0) return undefined
  const e2e = await E2eStreamsRepository.getByStreamId(pool, invocation.workspaceId, invocation.rootStreamId)
  if (!e2e) return undefined
  const wraps = await StreamE2eKeyWrapsRepository.listForStream(pool, invocation.workspaceId, invocation.rootStreamId)
  const bikKeyId = selectCoveringKeyId(bikKeyIds, wraps, new Set([e2e.currentKeyGeneration]))
  if (!bikKeyId) return undefined
  const botWraps = wraps.filter(
    (w) => w.recipientKind === "bot" && w.recipientKeyId === bikKeyId && w.keyGeneration === e2e.currentKeyGeneration
  )
  return {
    wraps: botWraps.map((w) => ({ keyGeneration: w.keyGeneration, wrapEnc: w.wrapEnc, wrapCt: w.wrapCt })),
    reply: { keyGeneration: e2e.currentKeyGeneration, senderId: invocation.actorId },
  }
}

export interface PublicApiDeps {
  searchService: SearchService
  memoExplorerService: MemoExplorerService
  preparedRecall: PreparedRecall
  attachmentService: AttachmentService
  botChannelService: BotChannelService
  botRuntimeService: BotRuntimeService
  /**
   * The shared presence/renew/steps write path. Production wires the single
   * instance also handed to the `/bot` socket (INV-13); when omitted (tests,
   * standalone handler construction) it is built from the deps below so the
   * REST handlers behave identically without every caller threading it.
   */
  botRuntimeWriteOps?: BotRuntimeWriteOps
  /** Production shares one resolver with the doc handlers (INV-13); omitted, it is built from `pool`. */
  getAccessibleStreamIds?: (req: Request) => Promise<string[]>
  streamService: StreamService
  eventService: EventService
  /**
   * Production wires the shared instance from `registerRoutes` (INV-13); when
   * omitted (tests, standalone construction) one is built from `pool`, which is
   * its only dependency.
   */
  conversationService?: ConversationService
  labelService: LabelService
  labelAssignmentService: LabelAssignmentService
  /** Production wires the shared instance (INV-13); omitted, one is built from `pool`, its only dependency. */
  featureFlagService?: FeatureFlagService
  pool: Pool
  io: Server
}

/** The streams the current key can read. Archiving blocks writes, so archive state never narrows this. */
export function createAccessibleStreamIdsResolver({
  pool,
  botChannelService,
}: {
  pool: Pool
  botChannelService: BotChannelService
}) {
  return async function getAccessibleStreamIds(req: Request): Promise<string[]> {
    if (req.sandboxSession) {
      return sandboxReadableStreamIds(pool, req.sandboxSession)
    }
    if (req.userApiKey) {
      return resolveUserAccessibleStreamIds(pool, req.workspaceId!, req.user!.id, {
        archiveStatus: ["active", "archived"],
      })
    }
    if (req.botApiKey) {
      return botChannelService.getAccessibleStreamIdsForBot(req.workspaceId!, req.botApiKey.botId)
    }
    throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
  }
}

export function createPublicApiHandlers({
  searchService,
  memoExplorerService,
  preparedRecall,
  attachmentService,
  botChannelService,
  botRuntimeService,
  botRuntimeWriteOps: providedWriteOps,
  getAccessibleStreamIds: providedGetAccessibleStreamIds,
  streamService,
  eventService,
  conversationService: providedConversationService,
  labelService,
  labelAssignmentService,
  featureFlagService: providedFeatureFlagService,
  pool,
  io,
}: PublicApiDeps) {
  const featureFlagService = providedFeatureFlagService ?? new FeatureFlagService(pool)
  const botRuntimeWriteOps =
    providedWriteOps ?? createBotRuntimeWriteOps({ pool, io, botRuntimeService, botChannelService })
  const conversationService = providedConversationService ?? new ConversationService(pool)
  const getAccessibleStreamIds =
    providedGetAccessibleStreamIds ?? createAccessibleStreamIdsResolver({ pool, botChannelService })

  async function findEmoji(workspaceId: string, type: EmojiTypeFilter, query?: string): Promise<EmojiEntry[]> {
    const native = type === "custom" ? [] : getEmojiList()
    const custom = type === "native" ? [] : await listCustomEmojiEntries(pool, workspaceId)
    const needle = query && stripEmojiColons(query.toLowerCase())
    return [...native, ...custom].filter(
      (entry) => !needle || [...entry.aliases, ...entry.keywords].some((term) => term.toLowerCase().includes(needle))
    )
  }

  function memoAudienceForRequest(req: Request, accessibleStreamIds: string[]): MemoAudience {
    return req.userApiKey
      ? { kind: "users", userIds: [req.user!.id] }
      : { kind: "streams", streamIds: accessibleStreamIds, browses: !req.sandboxSession }
  }

  /**
   * Resolve the response-level `slots` map for a page of returned messages.
   * Lazy — no access query runs when no returned message references a shared
   * source.
   */
  async function resolveSlots(
    req: Request,
    contentJsons: Iterable<JSONContent | null | undefined>
  ): Promise<WireSlotMap> {
    const slots = await resolvePublicMessageSlots(
      pool,
      req.workspaceId!,
      () => getAccessibleStreamIds(req),
      contentJsons
    )
    await noteSandboxReads(
      req,
      Object.values(slots).flatMap((slot) => (slot.state === "ok" ? [slot.streamId] : []))
    )
    return slots
  }

  /** Check if a single stream is readable by the current key. */
  async function assertStreamAccessible(req: Request, streamId: string): Promise<void> {
    if (req.sandboxSession) {
      if (!(await isSandboxStreamReadable(pool, req.sandboxSession, streamId))) {
        throw new HttpError("Stream not accessible", { status: 403, code: "FORBIDDEN" })
      }
      return
    }
    if (req.userApiKey) {
      const stream = await streamService.tryAccess(streamId, req.workspaceId!, req.user!.id)
      if (!stream) {
        throw new HttpError("Stream not accessible", { status: 403, code: "FORBIDDEN" })
      }
      return
    }
    if (req.botApiKey) {
      const accessible = await botChannelService.isStreamAccessibleForBot(
        req.workspaceId!,
        req.botApiKey.botId,
        streamId
      )
      if (!accessible) {
        throw new HttpError("Stream not accessible", { status: 403, code: "FORBIDDEN" })
      }
      return
    }
    throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
  }

  /** Whether `stream` is archived itself or sealed by an archived ancestor. */
  async function isEffectivelyArchived(stream: Stream): Promise<boolean> {
    if (stream.archivedAt != null) return true
    return StreamRepository.isEffectivelyArchived(pool, stream.workspaceId, stream.id)
  }

  /** The effectively archived ids on one list page. A page listed without archived rows has none to mark. */
  async function archivedStreamIdsOnPage(
    workspaceId: string,
    streamIds: string[],
    showArchived: boolean
  ): Promise<Set<string>> {
    if (!showArchived) return new Set()
    return new Set(await StreamRepository.filterEffectivelyArchivedIds(pool, workspaceId, streamIds))
  }

  /** A nameless thread borrows its parent's name on the wire, so serializing one needs the parent row. */
  async function displayNameContext(stream: Stream): Promise<DisplayNameContext | undefined> {
    if (stream.type !== StreamTypes.THREAD || stream.displayName !== null || !stream.parentStreamId) return undefined
    const parent = await StreamRepository.findById(pool, stream.workspaceId, stream.parentStreamId)
    return parent ? { parentStream: parent } : undefined
  }

  /**
   * The service flip carries the authority check under lock, so the gate here
   * only hides streams the key cannot read at all.
   */
  function setStreamArchived(archived: boolean) {
    return async function archiveHandler(req: Request, res: Response) {
      const streamId = req.params.streamId
      await assertStreamAccessible(req, streamId)
      const stream = await streamService.setStreamArchived(req.workspaceId!, streamId, apiKeyPrincipal(req), archived)
      if (!stream) throw new HttpError("Stream not found", { status: 404, code: "NOT_FOUND" })
      res.json({ data: serializeStream(stream, await isEffectivelyArchived(stream), await displayNameContext(stream)) })
    }
  }

  /**
   * Reject a plaintext write into an end-to-end-encrypted stream. Used by the
   * write paths that still carry plaintext only (message edits, the invocation
   * response callback): a row there would break the encryption guarantee — the
   * same INV-E1 mismatch the first-party handler blocks. We fail before any
   * insert. `sendMessage` uses the symmetric gate below instead, since it can
   * carry a sealed body.
   */
  async function assertNotE2eStream(workspaceId: string, streamId: string): Promise<void> {
    if (await E2eStreamsRepository.isE2eStream(pool, workspaceId, streamId)) {
      throw new HttpError("Stream is end-to-end encrypted; the public API cannot post plaintext to it", {
        status: 400,
        code: "E2E_STREAM_PLAINTEXT_UNSUPPORTED",
      })
    }
  }

  /**
   * INV-E1 both ways: a plaintext body must not land in a sealed stream and a
   * sealed body must not land in a plaintext one. Same codes as the first-party
   * handler, so a client that seals for one door reads the same failures at the
   * other.
   */
  async function assertE2eMatchesStream(workspaceId: string, streamId: string, isSealedBody: boolean): Promise<void> {
    const isE2eStream = await E2eStreamsRepository.isE2eStream(pool, workspaceId, streamId)
    if (isE2eStream === isSealedBody) return
    throw new HttpError(
      isE2eStream
        ? "Stream is end-to-end encrypted; send a sealed body"
        : "Stream is not end-to-end encrypted; send plaintext content",
      { status: 400, code: isE2eStream ? "E2E_STREAM_REQUIRES_CIPHERTEXT" : "E2E_PAYLOAD_REQUIRES_E2E_STREAM" }
    )
  }

  /**
   * Resolve and authorize a sealed bot session callback — the HTTP adapter over
   * the transport-neutral `authorizeSealedCallback` core (shared with the
   * `bot:invocation:sealed-steps` WS frame via `recordSealedSteps`). The verified
   * token IS the per-claim claim token (model A); it is returned so the
   * `/sealed-complete` claim flip scopes by it without re-reading the header,
   * keeping that security dependency explicit rather than an implicit `!`.
   */
  async function authorizeSealedInvocationCallback(
    req: Request,
    opts: { acceptCompletedSession?: boolean; acceptFailedSession?: boolean } = {}
  ) {
    if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
    return authorizeSealedCallback(
      pool,
      {
        workspaceId: req.workspaceId!,
        botId: req.botApiKey.botId,
        invocationId: req.params.invocationId,
        callbackToken: req.header(THREA_CALLBACK_TOKEN_HEADER),
      },
      opts
    )
  }

  /** Bind completed writes to the runtime identity from the current claim generation (INV-20). */
  async function assertCompletedClaimStillLinked(
    tx: PoolClient,
    params: { workspaceId: string; botId: string; invocation: BotInvocation }
  ): Promise<void> {
    const { invocation } = params
    let runtimeSessionId: string | null = null
    if (
      invocation.claimedRuntimeSessionId !== null &&
      invocation.claimedRuntimeSessionClaimToken !== null &&
      invocation.claimToken !== null &&
      invocation.claimedRuntimeSessionClaimToken === invocation.claimToken
    ) {
      runtimeSessionId = invocation.claimedRuntimeSessionId
    } else if (invocation.claimedRuntimeSessionId === null && invocation.claimedRuntimeSessionClaimToken === null) {
      runtimeSessionId = invocation.targetRuntimeSessionId
    }
    if (!invocation.claimedByInstanceId || !runtimeSessionId) {
      throw new HttpError("The runtime session that claimed this invocation is no longer linked", {
        status: 404,
        code: "RUNTIME_LINK_ENDED",
      })
    }
    const link = await botRuntimeService.findActiveSessionLinkForCompletedClaim(tx, {
      workspaceId: params.workspaceId,
      botId: params.botId,
      instanceId: invocation.claimedByInstanceId,
      runtimeSessionId,
    })
    if (!link || link.instanceId !== invocation.claimedByInstanceId || link.runtimeSessionId !== runtimeSessionId) {
      throw new HttpError("The runtime session that claimed this invocation is no longer linked", {
        status: 404,
        code: "RUNTIME_LINK_ENDED",
      })
    }
  }

  /** Bind idempotent replay to the bot, create-event actor, and session that made the request. */
  async function findOwnTurnMessageByClientId(
    tx: PoolClient,
    params: {
      workspaceId: string
      streamId: string
      clientMessageId: string
      botId: string
      sessionId: string
      expectedId?: string
    }
  ): Promise<Message | null> {
    const existing = await MessageRepository.findByClientMessageId(
      tx,
      params.workspaceId,
      params.streamId,
      params.clientMessageId
    )
    if (!existing) return null
    const createdEvent = await StreamEventRepository.findByMessageId(
      tx,
      params.workspaceId,
      params.streamId,
      existing.id
    )
    if (
      (params.expectedId !== undefined && existing.id !== params.expectedId) ||
      existing.authorId !== params.botId ||
      existing.authorType !== AuthorTypes.BOT ||
      createdEvent?.actorId !== params.botId ||
      createdEvent.actorType !== AuthorTypes.BOT ||
      (createdEvent.payload as { sessionId?: string }).sessionId !== params.sessionId
    ) {
      throw invocationClaimNotFound()
    }
    return existing
  }

  async function terminalizeBotDenial(params: {
    error: unknown
    session: { id: string; workspaceId: string; streamId: string; personaId: string; triggerMessageId: string | null }
    stream: Stream
    botId: string
    callbackToken: string
    instanceId?: string
  }): Promise<void> {
    const denial = params.error as { code?: string; details?: { reason?: string } }
    if (denial.code !== "STREAM_READ_ONLY" && denial.code !== "STREAM_NOT_FOUND") throw params.error
    const reason = denial.code === "STREAM_NOT_FOUND" ? "not_a_member" : (denial.details?.reason ?? "not_a_member")
    const terminalError = `STREAM_READ_ONLY:${reason}`
    const won = await withTransaction(pool, async (client) => {
      const claim = params.instanceId
        ? await botRuntimeService.findActiveClaimForUpdate(client, {
            workspaceId: params.stream.workspaceId,
            botId: params.botId,
            invocationId: params.session.id,
            instanceId: params.instanceId,
            claimToken: params.callbackToken,
          })
        : await botRuntimeService.findActiveClaimForUpdateByToken(client, {
            workspaceId: params.stream.workspaceId,
            botId: params.botId,
            invocationId: params.session.id,
            claimToken: params.callbackToken,
          })
      if (!claim) return false
      const failed = await botRuntimeService.failInvocationInTransaction(client, {
        workspaceId: params.stream.workspaceId,
        botId: params.botId,
        invocationId: params.session.id,
        instanceId: params.instanceId,
        claimToken: params.callbackToken,
        errorMessage: terminalError,
      })
      if (!failed) return false
      return failSessionWithLifecycleInTransaction(client, params.session, params.stream, terminalError)
    })
    if (won) {
      io.to(`ws:${params.stream.workspaceId}:agent_session:${params.session.id}`).emit("agent_session:failed", {
        sessionId: params.session.id,
      })
      emitAgentActivityEnded(io, {
        workspaceId: params.stream.workspaceId,
        streamId: params.stream.id,
        parentStreamId: params.stream.rootStreamId,
        sessionId: params.session.id,
        triggerMessageId: params.session.triggerMessageId,
      })
    }
  }

  async function loadCompletedInvocationReplay(
    client: PoolClient,
    invocation: BotInvocation,
    botId: string,
    callbackToken: string
  ): Promise<{ invocationId: string; sessionId: string; message: Message | null } | null> {
    const session = await AgentSessionRepository.findById(client, invocation.workspaceId, invocation.id)
    if (
      !session ||
      session.status !== AgentSessionStatuses.COMPLETED ||
      session.personaId !== botId ||
      session.streamId !== invocation.responseStreamId
    ) {
      return null
    }
    if (session.callbackTokenHash) verifyCallbackToken(session, callbackToken)
    const message = session.responseMessageId
      ? await MessageRepository.findById(client, invocation.workspaceId, session.responseMessageId)
      : null
    if (session.responseMessageId && !message) return null
    if (
      message &&
      (message.streamId !== invocation.responseStreamId ||
        message.authorType !== AuthorTypes.BOT ||
        message.authorId !== botId)
    ) {
      return null
    }
    return { invocationId: invocation.id, sessionId: session.id, message }
  }

  async function resolveCompletedInvocationReplay(
    client: PoolClient,
    params: {
      workspaceId: string
      botId: string
      invocationId: string
      claimToken: string
      instanceId?: string
    }
  ): Promise<{ invocationId: string; sessionId: string; message: Message | null } | null> {
    const snapshot = await botRuntimeService.findInvocationForCallback(client, params)
    if (!snapshot || snapshot.status !== "completed") return null
    await resolveLockedStreamAuthorities(client, {
      workspaceId: params.workspaceId,
      streamIds: [snapshot.responseStreamId],
      principal: { kind: "bot", botId: params.botId },
    })
    const invocation = await botRuntimeService.findCompletedInvocationForReplay(client, params)
    if (!invocation || invocation.responseStreamId !== snapshot.responseStreamId) return null
    return loadCompletedInvocationReplay(client, invocation, params.botId, params.claimToken)
  }

  /** The emoji is validated before the actor lookup so a malformed request never reveals whether the message exists. */
  async function resolveMessageReaction(req: Request, intent: "add" | "remove") {
    const { messageId, emoji } = validateRequest(messageReactionParamsSchema, req.params)
    const shortcode =
      intent === "add"
        ? await requireWorkspaceShortcode(pool, req.workspaceId!, emoji)
        : requireRemovableShortcode(emoji)
    const { message: existing, actorId, actorType } = await resolveMessageMutation(messageId, req)
    return {
      workspaceId: req.workspaceId!,
      messageId,
      streamId: existing?.streamId ?? "stream_missing",
      emoji: shortcode,
      userId: actorId,
      actorType,
    }
  }

  /** Resolve mutation actor independently; message snapshot is only a placement hint. */
  async function resolveMessageMutation(messageId: string, req: Request) {
    const message = await eventService.getMessageById(req.workspaceId!, messageId)
    if (req.userApiKey) {
      return { message, actorId: req.user!.id, actorType: AuthorTypes.USER as AuthorType, displayName: req.user!.name }
    }
    if (req.botApiKey) {
      const bot = await BotRepository.findById(pool, req.workspaceId!, req.botApiKey.botId)
      if (!bot || bot.archivedAt) {
        throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
      }
      return { message, actorId: bot.id, actorType: AuthorTypes.BOT as AuthorType, displayName: bot.name }
    }
    throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
  }

  /**
   * Find a conversation and verify the key can read it. Access is the anchor
   * stream's (a thread anchor resolves through its root, INV-62); a missing or
   * cross-workspace id is a 404.
   */
  async function resolveAccessibleConversation(req: Request, conversationId: string): Promise<Conversation> {
    const conversation = await ConversationRepository.findById(pool, req.workspaceId!, conversationId)
    if (!conversation) {
      throw new HttpError("Conversation not found", { status: 404, code: "NOT_FOUND" })
    }
    await assertStreamAccessible(req, conversation.streamId)
    return conversation
  }

  /** A sandbox command's output carries the streams it read, so its turn digest stays access-checked. */
  async function noteSandboxReads(req: Request, streamIds: Iterable<string | null>): Promise<void> {
    if (!req.sandboxSession) return
    const ids = [...new Set(streamIds)].filter((id): id is string => id !== null)
    await recordSandboxReads(pool, req.sandboxSession, ids)
  }

  async function resolveAccessibleAttachment(
    req: Request,
    attachmentId: string
  ): Promise<{ attachment: Attachment; viaStreamIds: string[] }> {
    const accessibleStreamIds = await getAccessibleStreamIds(req)
    const access = await attachmentService.getAccessibleVia(attachmentId, {
      workspaceId: req.workspaceId!,
      accessibleStreamIds,
    })
    if (!access || (req.sandboxSession && access.attachment.e2eOnly)) {
      throw new HttpError("Attachment not found", { status: 404, code: "NOT_FOUND" })
    }
    return access
  }

  function largeUploader(req: Request): { uploadedBy: string; largeUploadsEnabled: () => Promise<boolean> } {
    const workspaceId = req.workspaceId!
    if (req.userApiKey) {
      const { id, workosUserId } = req.user!
      return {
        uploadedBy: id,
        largeUploadsEnabled: async () =>
          (await featureFlagService.getFlag(workspaceId, workosUserId, "largeUploads")) === "on",
      }
    }
    if (req.botApiKey) {
      return {
        uploadedBy: req.botApiKey.botId,
        largeUploadsEnabled: async () =>
          (await featureFlagService.getWorkspaceFlag(workspaceId, "largeUploads")) === "on",
      }
    }
    throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
  }

  function claimRefusalError(refusal: ClaimRefusal): HttpError {
    switch (refusal.status) {
      case "reservation_not_found":
      case "attachment_not_found":
      case "forbidden":
        return new HttpError("Attachment upload not found", { status: 404, code: "NOT_FOUND" })
      case "not_multipart":
        return new HttpError("Attachment upload is not a part upload", { status: 409, code: "NOT_MULTIPART" })
      case "already_complete":
        return new HttpError("Attachment upload is already complete", { status: 409, code: "UPLOAD_ALREADY_COMPLETE" })
    }
  }

  function sendCompletedLargeUpload(res: Response, result: ClaimRefusal | CompleteMultipartUploadResult) {
    switch (result.status) {
      case "created":
        return res.status(201).json({ data: serializeAttachmentUpload(result.attachment) })
      case "parts_missing":
        throw new HttpError("Upload is missing parts", {
          status: 409,
          code: "PARTS_MISSING",
          details: { missingPartNumbers: result.missingPartNumbers },
        })
      case "blocked":
        return res.status(400).json({ error: result.reason })
      case "size_mismatch":
        throw new HttpError(
          `Uploaded size ${result.receivedSizeBytes} does not match reserved size ${result.expectedSizeBytes}`,
          { status: 400, code: "SIZE_MISMATCH" }
        )
      case "conflict":
        throw new HttpError(result.reason, { status: 409, code: "UPLOAD_CONFLICT" })
      default:
        throw claimRefusalError(result)
    }
  }

  return {
    async startAttachmentUpload(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const body = validateRequest(startAttachmentUploadSchema, req.body)
      if (body.sizeBytes <= ATTACHMENT_SINGLE_REQUEST_MAX_BYTES) {
        throw new HttpError(
          `Files of ${ATTACHMENT_SINGLE_REQUEST_MAX_BYTES} bytes or less use the single-request upload (uploadAttachment)`,
          { status: 400, code: "USE_SINGLE_REQUEST_UPLOAD" }
        )
      }
      const uploader = largeUploader(req)
      const largeUploadsEnabled = await uploader.largeUploadsEnabled()
      const maxSizeBytes = maxReservableSizeBytes({ e2e: false, flagOn: largeUploadsEnabled })
      if (body.sizeBytes > maxSizeBytes) {
        throw new HttpError(`Files over ${maxSizeBytes} bytes cannot be uploaded`, {
          status: 400,
          code: "ATTACHMENT_TOO_LARGE",
          details: { maxSizeBytes },
        })
      }
      const { attachment, multipart } = await attachmentService.reserve({
        id: generateAttachmentId(),
        workspaceId,
        uploadedBy: uploader.uploadedBy,
        filename: body.filename,
        mimeType: body.mimeType,
        sizeBytes: body.sizeBytes,
        e2e: false,
        largeUploadsEnabled,
      })
      if (!multipart) {
        throw new HttpError("Large upload was not offered parts", { status: 500, code: "INTERNAL_ERROR" })
      }
      res.status(201).json({
        data: { attachment: serializeAttachmentUpload(attachment), ...multipart },
      })
    },

    async signAttachmentUploadParts(req: Request, res: Response) {
      const { partNumbers } = validateRequest(signUploadPartsSchema, req.body)
      const claim = await attachmentService.claimReservedUpload({
        workspaceId: req.workspaceId!,
        attachmentId: req.params.attachmentId,
        uploadedBy: largeUploader(req).uploadedBy,
        multipart: true,
      })
      if (claim.status !== "claimed") throw claimRefusalError(claim)
      const result = await attachmentService.signUploadParts({
        attachment: claim.attachment,
        upload: claim.upload,
        partNumbers,
      })
      if (result.status === "invalid_part_numbers") {
        throw new HttpError("Part numbers out of range", {
          status: 400,
          code: "INVALID_PART_NUMBERS",
          details: { invalidPartNumbers: result.invalidPartNumbers },
        })
      }
      res.json({ data: { parts: result.parts, uploaded: result.uploaded, expiresIn: result.expiresIn } })
    },

    async completeAttachmentUpload(req: Request, res: Response) {
      const result = await attachmentService.completeMultipartReservation({
        workspaceId: req.workspaceId!,
        attachmentId: req.params.attachmentId,
        uploadedBy: largeUploader(req).uploadedBy,
      })
      sendCompletedLargeUpload(res, result)
    },

    async uploadAttachment(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const uploadedBy = req.sandboxSession?.personaId ?? (req.userApiKey ? req.user!.id : req.botApiKey?.botId)
      if (!uploadedBy) throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })

      const file = req.file
      if (!file || !file.key) {
        return res.status(400).json({ error: "No file provided" })
      }
      const attachmentId = req.attachmentId
      if (!attachmentId) {
        throw new HttpError("Attachment id was not generated", { status: 500, code: "INTERNAL_ERROR" })
      }

      // E2E uploads are bot-only: a sealed harness turn binds the ciphertext row
      // via the sealed-messages/sealed-complete `attachmentIds` and seals the
      // per-file key into the payload's `attachmentRefs`, exactly like the
      // first-party client. User API keys have no sealed message-write path on
      // the public API, so an accepted E2E row could never be referenced by a
      // matching message — keep rejecting those loudly.
      const e2e = parseE2eUploadFlag(req.body)
      if (e2e && !req.botApiKey) {
        throw new HttpError("E2E attachment uploads require a bot API key on the public API", {
          status: 400,
          code: "E2E_UPLOAD_UNSUPPORTED",
        })
      }

      const uploadResult = await attachmentService.createForUpload({
        ...buildUploadParams(
          {
            id: attachmentId,
            workspaceId,
            uploadedBy,
            filename: file.originalname,
            mimeType: file.mimetype,
            sizeBytes: file.size,
            storagePath: file.key,
          },
          e2e
        ),
        // Sandbox output belongs to the agent's stream from the start, so the
        // reply that links it passes the send path's accessible-stream check.
        streamId: req.sandboxSession?.streamId,
      })

      if (uploadResult.status === "cleanup_failed") {
        throw new HttpError("Attachment quarantined and cleanup failed", { status: 500, code: "INTERNAL_ERROR" })
      }
      if (uploadResult.status === "blocked") {
        return res.status(400).json({ error: uploadResult.reason })
      }

      res.status(201).json({ data: serializeAttachmentUpload(uploadResult.attachment) })
    },

    async upsertBotRuntimePresence(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(upsertPresenceSchema, req.body)
      const presence = await botRuntimeWriteOps.applyPresence({
        workspaceId: req.workspaceId!,
        botId: req.botApiKey.botId,
        runtimeKind: data.runtimeKind,
        instanceId: data.instanceId,
        runtimeSessionId: data.runtimeSessionId,
        displayName: data.displayName,
        status: data.status,
        acceptingInvocations: data.acceptingInvocations,
        capabilities: data.capabilities,
        manifest: data.manifest ?? null,
        statusText: data.statusText,
        publicKey: data.publicKey,
        publicKeyId: data.publicKeyId,
        e2eKeys: data.e2eKeys,
      })
      res.json({
        data: {
          ...presence,
          lastSeenAt: presence.lastSeenAt.toISOString(),
          createdAt: presence.createdAt.toISOString(),
          updatedAt: presence.updatedAt.toISOString(),
        },
      })
    },

    async createBotRuntimeSession(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(createRuntimeSessionSchema, req.body)
      const bot = await BotRepository.findById(pool, req.workspaceId!, req.botApiKey.botId)
      if (!bot || bot.archivedAt) throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
      if (bot.type !== "personal") {
        throw new HttpError("Runtime sessions require a personal bot owner", {
          status: 400,
          code: "PERSONAL_BOT_REQUIRED",
        })
      }
      // An E2E session wraps the stream key to the bot OWNER's identity key, so
      // the declared key must be the owner's CURRENT one — wrapping to a stale
      // or foreign key would create a scratchpad the owner can never open.
      if (data.e2e) {
        const ownerKey = await UserE2eKeysRepository.getActiveByUser(pool, req.workspaceId!, bot.ownerUserId)
        if (!ownerKey || ownerKey.keyId !== data.e2e.ownerKeyId) {
          throw new HttpError("ownerKeyId does not match the bot owner's active encryption key", {
            status: 400,
            code: "E2E_OWNER_KEY_MISMATCH",
          })
        }
      }

      const requiredRuntimeTraits = ["active-scratchpad"] as const
      const identity = {
        workspaceId: req.workspaceId!,
        botId: bot.id,
        instanceId: data.instanceId,
        runtimeSessionId: data.runtimeSessionId,
        runtimeKind: data.runtimeKind,
      }
      const resumeLink = async (link: BotRuntimeSessionLink) => {
        await withTransaction(pool, (client) =>
          botRuntimeService.repairBotTraitsInTransaction(client, {
            workspaceId: req.workspaceId!,
            botId: bot.id,
            traits: requiredRuntimeTraits,
          })
        )
        return res.json({
          data: {
            linkId: link.id,
            rootStreamId: link.rootStreamId,
            activeStreamId: link.activeStreamId,
            runtimeSessionId: link.runtimeSessionId,
            streamUrlPath: `/w/${req.workspaceId!}/s/${link.activeStreamId}`,
            // The resumed scratchpad's actual encryption state — a harness that
            // asked for e2e can detect a plaintext resume (and vice versa).
            e2eEnabled: await E2eStreamsRepository.isE2eStream(pool, req.workspaceId!, link.rootStreamId),
          },
        })
      }
      // Unique violation on the runtime-session identity: another writer (the
      // unarchive consumer, a concurrent create for the same identity) linked
      // it between our reads above and the insert. The whole create rolled
      // back (no orphan stream) — resume that link instead of surfacing a 500.
      const resumeAfterIdentityConflict = async (error: unknown) => {
        if (!isUniqueViolation(error)) throw error
        const revived = await botRuntimeService.findActivePiRemoteSession(identity)
        // An archive-ended link keeps its runtime_session_id (only `/done`
        // retires it), so that identity attached to a different scratchpad
        // lands here with nothing to resume. Typed so it is not a 500 (INV-32).
        if (!revived) {
          throw new HttpError("A conflicting runtime session link already exists for this identity", {
            status: 409,
            code: "RUNTIME_SESSION_CONFLICT",
            cause: error as Error,
          })
        }
        return resumeLink(revived)
      }

      const existingLink = await botRuntimeService.findActivePiRemoteSession(identity)
      if (existingLink) return resumeLink(existingLink)

      if (data.attachTo) {
        let attached: Awaited<ReturnType<typeof botRuntimeService.attachRuntimeSessionToThread>>
        try {
          attached = await botRuntimeService.attachRuntimeSessionToThread({
            workspaceId: req.workspaceId!,
            botId: bot.id,
            ownerUserId: bot.ownerUserId,
            runtimeKind: data.runtimeKind,
            instanceId: data.instanceId,
            runtimeSessionId: data.runtimeSessionId,
            rootStreamId: data.attachTo.rootStreamId,
            anchorId: data.attachTo.anchorId,
            displayName: data.displayName,
            localCwd: data.localCwd,
            traits: requiredRuntimeTraits,
          })
        } catch (error) {
          return resumeAfterIdentityConflict(error)
        }
        return res.json({
          data: {
            linkId: attached.link.id,
            rootStreamId: attached.link.rootStreamId,
            activeStreamId: attached.link.activeStreamId,
            runtimeSessionId: attached.link.runtimeSessionId,
            streamUrlPath: `/w/${req.workspaceId!}/s/${attached.stream.id}`,
            e2eEnabled: attached.stream.e2eEnabled === true,
          },
        })
      }

      // Archive→unarchive reattach: the runtime re-issues session-create with
      // the same identity after its link was archive-ended. Revive that link
      // (same scratchpad) rather than minting a duplicate; while the scratchpad
      // is still archived, refuse loudly so a self-healing client can tell
      // "wait" apart from "create" (INV-11).
      const reattachParams = {
        workspaceId: req.workspaceId!,
        botId: bot.id,
        runtimeKind: data.runtimeKind,
        instanceId: data.instanceId,
        runtimeSessionId: data.runtimeSessionId,
      }
      let reattach = await botRuntimeService.reattachArchivedRuntimeSession(reattachParams)
      if (reattach.status === "archived_stream" && data.ifArchived === "replace") {
        // A cold start doesn't wait on an archived scratchpad the user is done
        // with: retire its link (frees the identity) and fall through to a
        // fresh create. Nothing to retire means a concurrent unarchive won the
        // row — re-run the reattach so that revived link is resumed instead.
        const retired = await botRuntimeService.retireArchivedRuntimeSession(reattachParams)
        reattach = retired ? { status: "none" } : await botRuntimeService.reattachArchivedRuntimeSession(reattachParams)
      }
      if (reattach.status === "archived_stream") {
        throw new HttpError("The linked scratchpad is archived; unarchive it to reattach", {
          status: 409,
          code: "SCRATCHPAD_ARCHIVED",
        })
      }
      if (reattach.status === "reattached") return resumeLink(reattach.link)

      if (data.ifMissing === "error") {
        throw new HttpError("No runtime session link exists for this identity", {
          status: 409,
          code: "RUNTIME_SESSION_NOT_FOUND",
        })
      }

      let created: Awaited<ReturnType<typeof botRuntimeService.createLinkedScratchpadSession>>
      try {
        created = await botRuntimeService.createLinkedScratchpadSession({
          workspaceId: req.workspaceId!,
          botId: bot.id,
          ownerUserId: bot.ownerUserId,
          runtimeKind: data.runtimeKind,
          instanceId: data.instanceId,
          runtimeSessionId: data.runtimeSessionId,
          displayName: data.displayName,
          localCwd: data.localCwd,
          memoryMode: data.memoryMode,
          labelName: data.labelName,
          description: data.description,
          traits: requiredRuntimeTraits,
          ...(data.e2e ? { e2e: { ownerKeyId: data.e2e.ownerKeyId } } : {}),
        })
      } catch (error) {
        return resumeAfterIdentityConflict(error)
      }
      const { link, stream } = created

      res.json({
        data: {
          linkId: link.id,
          rootStreamId: link.rootStreamId,
          activeStreamId: link.activeStreamId,
          runtimeSessionId: link.runtimeSessionId,
          streamUrlPath: `/w/${req.workspaceId!}/s/${stream.id}`,
          e2eEnabled: stream.e2eEnabled === true,
        },
      })
    },

    /**
     * The bot OWNER's active encryption key (public half + key id). A sealed
     * harness fetches this before creating an E2E session so it can declare the
     * owner key at create time and wrap the generation-0 stream key to it.
     * Public-key material only — never secret. 404 tells the harness the owner
     * has not set up encryption yet (the actionable next step for the user).
     */
    async getBotOwnerE2eKey(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const bot = await BotRepository.findById(pool, req.workspaceId!, req.botApiKey.botId)
      if (!bot || bot.archivedAt) throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
      if (bot.type !== "personal") {
        throw new HttpError("Only a personal bot has an owner key", { status: 400, code: "PERSONAL_BOT_REQUIRED" })
      }
      const key = await UserE2eKeysRepository.getActiveByUser(pool, req.workspaceId!, bot.ownerUserId)
      if (!key) {
        throw new HttpError("The bot owner has not set up encryption", {
          status: 404,
          code: "E2E_OWNER_KEY_NOT_FOUND",
        })
      }
      res.json({ data: { keyId: key.keyId, publicKey: key.publicKey.toString("base64") } })
    },

    /**
     * Store the generation-0 SSK wraps for a harness-created E2E scratchpad —
     * phase two of the two-phase creation (the wrap AAD binds to the stream id
     * minted in phase one). Only the stream's own bot actor may provision, only
     * at the current generation, and only while the generation has NO wraps:
     * slots are immutable (INV-20 upsert semantics), so a partial or replayed
     * provision can never splice wraps of two different keys together — the
     * whole batch lands in one transaction or the state stays empty.
     */
    async provisionStreamE2eKeyWraps(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(provisionSessionKeyWrapsSchema, req.body)
      const workspaceId = req.workspaceId!
      const streamId = req.params.streamId
      const e2e = await E2eStreamsRepository.getByStreamId(pool, workspaceId, streamId)
      if (!e2e) throw new HttpError("Stream is not end-to-end encrypted", { status: 400, code: "STREAM_NOT_E2E" })
      const actors = await E2eStreamActorsRepository.listForStream(pool, workspaceId, streamId)
      if (!actors.some((actor) => actor.kind === "bot" && actor.actorId === req.botApiKey!.botId)) {
        throw new HttpError("Bot is not an actor on this stream", { status: 403, code: "NOT_STREAM_ACTOR" })
      }
      if (data.keyGeneration !== e2e.currentKeyGeneration) {
        throw new HttpError(
          `Wraps target generation ${data.keyGeneration}; the stream is at ${e2e.currentKeyGeneration}`,
          { status: 400, code: "E2E_WRONG_KEY_GENERATION" }
        )
      }
      // The user slot is pinned to the declared owner key: a wrap for any other
      // user key would plant an unopenable owner slot.
      for (const wrap of data.wraps) {
        if (wrap.recipientKind === "user" && wrap.recipientKeyId !== e2e.ownerUserKeyId) {
          throw new HttpError("A user wrap must target the stream owner's key", {
            status: 400,
            code: "E2E_OWNER_KEY_MISMATCH",
          })
        }
      }
      await withTransaction(pool, async (client) => {
        // Serialize concurrent provisions on the stream's e2e row (INV-20):
        // without the lock, two racers could each see zero wraps and interleave
        // wraps of two DIFFERENT keys into the immutable slots — an unopenable
        // splice. With it, the loser re-reads after commit and 409s cleanly.
        await client.query(`SELECT 1 FROM e2e_streams WHERE workspace_id = $1 AND stream_id = $2 FOR UPDATE`, [
          workspaceId,
          streamId,
        ])
        const existing = await StreamE2eKeyWrapsRepository.listForStream(client, workspaceId, streamId)
        if (existing.some((wrap) => wrap.keyGeneration === data.keyGeneration)) {
          // A replay after success lands here; the harness treats it as done.
          throw new HttpError("This generation already has wraps", { status: 409, code: "E2E_ALREADY_PROVISIONED" })
        }
        await StreamE2eKeyWrapsRepository.insertMany(
          client,
          data.wraps.map((wrap) => ({
            workspaceId,
            streamId,
            keyGeneration: data.keyGeneration,
            recipientKeyId: wrap.recipientKeyId,
            recipientKind: wrap.recipientKind,
            wrapEnc: wrap.wrapEnc,
            wrapCt: wrap.wrapCt,
          }))
        )
      })
      res.json({ data: { stored: data.wraps.length } })
    },

    async renameBotRuntimeSession(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(renameRuntimeSessionSchema, req.body)
      const link = await botRuntimeService.findActivePiRemoteSession({
        workspaceId: req.workspaceId!,
        botId: req.botApiKey.botId,
        instanceId: data.instanceId,
        runtimeSessionId: data.runtimeSessionId,
      })
      if (!link) {
        throw new HttpError("No active runtime session link found", { status: 404, code: "NOT_FOUND" })
      }
      const updated = await streamService.updateStream(
        link.activeStreamId,
        { displayName: data.displayName },
        { workspaceId: req.workspaceId!, principal: { kind: "bot", botId: req.botApiKey.botId } }
      )
      if (!updated) {
        throw new HttpError("Linked stream not found", { status: 404, code: "NOT_FOUND" })
      }
      res.json({
        data: {
          linkId: link.id,
          rootStreamId: link.rootStreamId,
          activeStreamId: link.activeStreamId,
          runtimeSessionId: link.runtimeSessionId,
          streamUrlPath: `/w/${req.workspaceId!}/s/${link.activeStreamId}`,
          displayName: updated.displayName ?? data.displayName,
        },
      })
    },

    async rebindBotRuntimeSession(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(rebindRuntimeSessionSchema, req.body)
      const link = await botRuntimeService.rebindPiRemoteSessionInstance({
        workspaceId: req.workspaceId!,
        botId: req.botApiKey.botId,
        linkId: data.linkId,
        instanceId: data.instanceId,
        runtimeSessionId: data.runtimeSessionId,
        newInstanceId: data.newInstanceId,
      })
      if (!link) {
        throw new HttpError("No active runtime session link found", { status: 404, code: "NOT_FOUND" })
      }
      res.json({
        data: {
          linkId: link.id,
          rootStreamId: link.rootStreamId,
          activeStreamId: link.activeStreamId,
          runtimeSessionId: link.runtimeSessionId,
          streamUrlPath: `/w/${req.workspaceId!}/s/${link.activeStreamId}`,
        },
      })
    },

    async endBotRuntimeSession(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(endRuntimeSessionSchema, req.body)
      const ended = await botRuntimeService.endRuntimeSession({
        workspaceId: req.workspaceId!,
        botId: req.botApiKey.botId,
        instanceId: data.instanceId,
        runtimeSessionId: data.runtimeSessionId,
        exceptInvocationId: data.exceptInvocationId,
      })
      if (!ended) {
        throw new HttpError("No active runtime session link found", { status: 404, code: "NOT_FOUND" })
      }
      res.json({
        data: {
          linkId: ended.id,
          rootStreamId: ended.rootStreamId,
          activeStreamId: ended.activeStreamId,
          status: "ended" as const,
        },
      })
    },

    async briefBotRuntimeSession(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(briefRuntimeSessionSchema, req.body)
      const workspaceId = req.workspaceId!
      const botId = req.botApiKey.botId
      const bot = await BotRepository.findById(pool, workspaceId, botId)
      if (!bot || bot.archivedAt) throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
      if (bot.type !== "personal") {
        throw new HttpError("Runtime sessions require a personal bot owner", {
          status: 400,
          code: "PERSONAL_BOT_REQUIRED",
        })
      }
      const briefed = await botRuntimeService.briefRuntimeSession({
        workspaceId,
        botId,
        ownerUserId: bot.ownerUserId,
        instanceId: data.instanceId,
        runtimeSessionId: data.runtimeSessionId,
        contentMarkdown: normalizeMessage(data.content),
        thread: data.thread,
      })
      if (!briefed) throw new HttpError("No active runtime session link found", { status: 404, code: "NOT_FOUND" })
      res.status(201).json({
        data: { invocationId: briefed.invocation.id, streamId: briefed.invocation.responseStreamId },
      })
    },

    async adoptBotRuntimeRun(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(adoptRuntimeRunSchema, req.body)
      const invocation = await botRuntimeService.adoptRuntimeRun({
        ...data,
        workspaceId: req.workspaceId!,
        botId: req.botApiKey.botId,
        claimToken: randomUUID(),
      })
      setAuditSubjects(res, [{ type: "bot_invocation", id: invocation.id }])
      if (invocation.status !== "claimed") {
        return res.json({ data: { status: invocation.status, invocationId: invocation.id } })
      }
      const bot = await BotRepository.findById(pool, invocation.workspaceId, invocation.actorId)
      res.json({
        data: {
          status: "claimed",
          invocation: serializeInvocationClaim(invocation, bot),
        },
      })
    },

    async claimBotInvocation(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(claimInvocationSchema, req.body)
      // Claim doubles as a heartbeat: refresh presence as "available" on every
      // poll so Pi does not need a separate /presence call per tick. If a claim
      // lands we'll overwrite to "busy" right after.
      await botRuntimeWriteOps.touchPresence({
        workspaceId: req.workspaceId!,
        botId: req.botApiKey.botId,
        runtimeKind: data.runtimeKind,
        instanceId: data.instanceId,
        runtimeSessionId: data.runtimeSessionId,
        status: "available",
        acceptingInvocations: true,
      })
      const invocation = await botRuntimeService.claimNextInvocation({
        workspaceId: req.workspaceId!,
        botId: req.botApiKey.botId,
        runtimeKind: data.runtimeKind,
        instanceId: data.instanceId,
        runtimeSessionId: data.runtimeSessionId,
        supportedCapabilities: data.supportedCapabilities,
        claimTtlSeconds: data.claimTtlSeconds,
        responseStreamId: data.responseStreamId,
        excludeResponseStreamIds: data.excludeResponseStreamIds,
        invocationId: data.invocationId,
        claimToken: randomUUID(),
      })
      // An empty claim poll read nothing — runtimes poll every few seconds
      // forever, and logging each empty poll buries the log in heartbeat
      // cadence (2026-07-19 volume reckoning). A claim that hands over an
      // invocation is a real read and records with the invocation subject.
      if (!invocation) {
        res.locals.auditSkip = true
        return res.json({ data: null })
      }
      setAuditSubjects(res, [{ type: "bot_invocation", id: invocation.id }])
      await botRuntimeWriteOps.touchPresence({
        workspaceId: req.workspaceId!,
        botId: req.botApiKey.botId,
        runtimeKind: data.runtimeKind,
        instanceId: data.instanceId,
        runtimeSessionId: invocation.targetRuntimeSessionId ?? data.runtimeSessionId,
        status: "busy",
        acceptingInvocations: false,
      })
      const bot = await BotRepository.findById(pool, req.workspaceId!, req.botApiKey.botId)
      const isSessionControl = invocation.trigger === BotInvocationTriggers.SESSION_CONTROL

      // One delivery verdict per claim (Phase 2.4) drives both the sealed
      // assignment and the plaintext context so they can't disagree. The sealed
      // assignment is built BEFORE the session insert because it supplies the
      // callback binding (token hash + reply generation) the session row stores.
      const sealing = await resolveSealingContext(pool, {
        workspaceId: invocation.workspaceId,
        streamId: invocation.activeStreamId,
        actor: { kind: "bot", botId: invocation.actorId },
      })
      const verdict = resolveDeliveryVerdict({ trust: TrustTiers.THIRD_PARTY, sealing })
      let sealedContext: SealedTurnContext | undefined
      let sealedAck: Awaited<ReturnType<typeof buildSessionControlSealedAck>>
      let callbackBinding: { callbackTokenHash: string; replyKeyGeneration: number } | undefined
      if (!isSessionControl && verdict.delivery === "sealed") {
        sealedContext = await buildSealedClaimContext(pool, invocation, data.instanceId)
        callbackBinding = {
          callbackTokenHash: hashCallbackToken(invocation.claimToken!),
          replyKeyGeneration: sealedContext.reply.keyGeneration,
        }
      } else if (isSessionControl && verdict.delivery === "sealed") {
        // Session-control (e.g. /model) on an E2E scratchpad: no sealed turn, but
        // hand the harness the current-generation SSK wraps so it can seal the
        // command ack. Undefined when the bot can't seal (no BIK / wrap race) —
        // the harness then closes silently, exactly as before this shipped.
        sealedAck = await buildSessionControlSealedAck(pool, invocation, data.instanceId)
      }

      let claimValidForSession = true
      // Set only when this claim actually inserted the session row, so a replayed
      // claim doesn't re-light the parent timeline's indicator.
      let startedInThread: ParentActivityTarget | null = null
      if (!isSessionControl && bot && !bot.archivedAt) {
        await withTransaction(pool, async (client) => {
          const currentClaim = await botRuntimeService.findActiveClaimForUpdate(client, {
            workspaceId: invocation.workspaceId,
            botId: invocation.actorId,
            invocationId: invocation.id,
            instanceId: data.instanceId,
            claimToken: invocation.claimToken!,
          })
          if (!currentClaim || currentClaim.claimedSourceMessageRevision !== invocation.claimedSourceMessageRevision) {
            claimValidForSession = false
            return
          }
          const session = await botRuntimeService.startInvocationSessionInTransaction(
            client,
            invocation,
            bot,
            callbackBinding
          )
          if (!session) return
          startedInThread = parentActivityTarget(
            await StreamRepository.findById(client, invocation.workspaceId, invocation.responseStreamId)
          )
        })
      }
      if (!claimValidForSession) {
        res.locals.auditSkip = true
        return res.json({ data: null })
      }
      if (startedInThread && bot && invocation.sourceMessageId !== null) {
        emitAgentActivityStarted(io, {
          workspaceId: invocation.workspaceId,
          sessionId: invocation.id,
          triggerMessageId: invocation.sourceMessageId,
          personaName: bot.name,
          threadStreamId: invocation.responseStreamId,
          target: startedInThread,
        })
      }
      const context =
        invocation.trigger === "runtime-origin" ? undefined : await buildClaimContext(pool, invocation, verdict)
      res.json({
        data: {
          ...serializeInvocationClaim(invocation, bot),
          ...(context && { context }),
          ...(sealedContext && { sealedContext }),
          ...(sealedAck && { sealedAck }),
        },
      })
    },

    async renewBotInvocationClaim(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(renewInvocationClaimSchema, req.body)
      const renewed = await botRuntimeWriteOps.renewClaim({
        workspaceId: req.workspaceId!,
        botId: req.botApiKey.botId,
        invocationId: req.params.invocationId,
        instanceId: data.instanceId,
        claimToken: data.claimToken,
        claimTtlSeconds: data.claimTtlSeconds,
        knownSourceRevision: data.knownSourceRevision,
        restartRequiredRevision: data.restartRequiredRevision,
      })
      res.json({ data: renewed })
    },

    async reportBotInvocationProgress(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(reportInvocationProgressSchema, req.body)
      const claim = await withTransaction(pool, async (client) => {
        const claim = await botRuntimeService.findActiveClaimForUpdate(client, {
          workspaceId: req.workspaceId!,
          botId: req.botApiKey!.botId,
          invocationId: req.params.invocationId,
          instanceId: data.instanceId,
          claimToken: data.claimToken,
        })
        if (!claim) throw invocationClaimNotFound()
        const runtimeCommand = parseRuntimeCommandInvocationMetadata(claim.metadata)
        if (!runtimeCommand) {
          throw new HttpError("Invocation is not a slash command", { status: 409, code: "INVOCATION_NOT_COMMAND" })
        }
        await insertCommandProgressEvent(client, {
          workspaceId: req.workspaceId!,
          streamId: claim.responseStreamId,
          userId: claim.authorUserId,
          commandId: runtimeCommand.id,
          step: data.step,
        })
        return claim
      })
      res.json({ data: { invocationId: claim.id, status: claim.status } })
    },

    async recordBotInvocationStep(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(recordInvocationStepSchema, req.body)
      const result = await botRuntimeWriteOps.recordSteps({
        workspaceId: req.workspaceId!,
        botId: req.botApiKey.botId,
        invocationId: req.params.invocationId,
        instanceId: data.instanceId,
        claimToken: data.claimToken,
        steps: [
          {
            stepType: data.stepType,
            content: data.content,
            clientStepId: data.clientStepId,
            phase: data.phase,
            durationMs: data.durationMs,
          },
        ],
        statusText: data.statusText,
      })
      res.json({
        data: { invocationId: result.invocationId, sessionId: result.sessionId, stepId: result.steps[0].stepId },
      })
    },

    async sendBotInvocationMessage(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(sendInvocationMessageSchema, req.body)
      const workspaceId = req.workspaceId!
      const botId = req.botApiKey.botId
      const bot = await BotRepository.findById(pool, workspaceId, botId)
      if (!bot || bot.archivedAt) throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })

      const contentMarkdown = normalizeMessage(data.content)
      const contentJson = parseMarkdown(contentMarkdown, undefined, toEmoji)
      const attachmentIds = collectAttachmentReferenceIds(contentJson)

      let denialSession: AgentSession | null = null
      const message = await withTransaction(pool, async (tx) => {
        denialSession = null
        const callbackParams = {
          workspaceId,
          botId,
          invocationId: req.params.invocationId,
          instanceId: data.instanceId,
          claimToken: data.claimToken,
        }
        const snapshot = await botRuntimeService.findInvocationForCallback(tx, callbackParams)
        if (!snapshot) throw invocationClaimNotFound()
        if (snapshot.trigger === BotInvocationTriggers.SESSION_CONTROL) {
          throw new HttpError("Session-control invocations post no turn messages", {
            status: 409,
            code: "SESSION_CONTROL_MESSAGE_UNSUPPORTED",
          })
        }
        const callbackSession = await AgentSessionRepository.findById(tx, workspaceId, snapshot.id)
        if (
          snapshot.status === "claimed" &&
          callbackSession &&
          (callbackSession.status === AgentSessionStatuses.RUNNING ||
            callbackSession.status === AgentSessionStatuses.FAILED) &&
          callbackSession.personaId === botId &&
          callbackSession.streamId === snapshot.responseStreamId
        ) {
          denialSession = callbackSession
        }
        // Keep stream, invocation, and session lock order aligned with completion to avoid ABBA deadlocks.
        await resolveLockedStreamAuthorities(tx, {
          workspaceId,
          streamIds: [snapshot.responseStreamId],
          principal: { kind: "bot", botId },
        })
        // A committed idempotent retry performs no new authorized write.
        if (data.clientMessageId) {
          const existing = await findOwnTurnMessageByClientId(tx, {
            workspaceId,
            streamId: snapshot.responseStreamId,
            clientMessageId: data.clientMessageId,
            botId,
            sessionId: snapshot.id,
          })
          if (existing) return existing
        }
        const activeClaim = await botRuntimeService.findActiveClaimForUpdate(tx, callbackParams)
        const invocation = activeClaim ?? (await botRuntimeService.findCompletedInvocationForReplay(tx, callbackParams))
        if (!invocation || invocation.responseStreamId !== snapshot.responseStreamId) {
          throw invocationClaimNotFound()
        }
        // INV-E1/INV-E7: cleartext must never land in an E2E stream — a sealed
        // harness posts through `/sealed-messages` instead.
        if (await E2eStreamsRepository.isE2eStream(tx, workspaceId, invocation.responseStreamId)) {
          throw new HttpError("Stream is end-to-end encrypted; use the sealed-messages endpoint", {
            status: 400,
            code: "E2E_STREAM_PLAINTEXT_UNSUPPORTED",
          })
        }
        const session = await AgentSessionRepository.findByIdForUpdate(tx, workspaceId, invocation.id)
        if (activeClaim) assertSessionRunningOrFailed(session)
        else assertSessionRunningOrCompleted(session)
        if (session.personaId !== botId) {
          throw new HttpError("Session does not belong to this bot", { status: 403, code: "FORBIDDEN" })
        }
        if (session.streamId !== invocation.responseStreamId) throw invocationClaimNotFound()
        if (activeClaim) denialSession = session
        if (!activeClaim) await assertCompletedClaimStillLinked(tx, { workspaceId, botId, invocation })
        return (
          await eventService.createMessageForPrincipalInTransaction(
            tx,
            { kind: "bot", botId },
            {
              workspaceId,
              streamId: invocation.responseStreamId,
              sessionId: session.id,
              authorId: botId,
              authorType: AuthorTypes.BOT,
              contentJson,
              contentMarkdown,
              ...(attachmentIds.length > 0 && { attachmentIds }),
              ...(data.clientMessageId && { clientMessageId: data.clientMessageId }),
              ...(data.metadata && { metadata: data.metadata }),
            }
          )
        ).message
      }).catch(async (error) => {
        const denial = error as { code?: string }
        if (denialSession && (denial.code === "STREAM_READ_ONLY" || denial.code === "STREAM_NOT_FOUND")) {
          const responseStream = await StreamRepository.findById(
            pool,
            denialSession.workspaceId,
            denialSession.streamId
          )
          if (responseStream?.workspaceId === workspaceId) {
            await terminalizeBotDenial({
              error,
              session: denialSession,
              stream: responseStream,
              botId,
              callbackToken: data.claimToken,
              instanceId: data.instanceId,
            })
          }
        }
        throw error
      })

      res.json({
        data: { invocationId: req.params.invocationId, sessionId: req.params.invocationId, messageId: message.id },
      })
    },

    /**
     * Open one in-flight sealed trace step the moment the bot's loop starts it —
     * the external sibling of the enclave's `/steps/started`. Content is sealed
     * when already known (reasoning/reply) and absent for tools (no result yet);
     * only `stepType` is clear. A later sealed `/steps` finalizes this `stepId` in
     * place. The whole sealed path is dark until `externalSealedDelivery` flips.
     */
    async startBotInvocationSealedStep(req: Request, res: Response) {
      const data = validateRequest(startSealedInvocationStepSchema, req.body)
      const { session, stream, bot, callbackToken } = await authorizeSealedInvocationCallback(req)
      assertReplyKeyGeneration(session, data.envelope)

      // Insert the in-flight row (no completed_at) + current_step_type in one
      // transaction (INV-6) so a reader never sees the step without its type;
      // step_number is computed atomically in the INSERT (INV-20).
      let persisted: AgentSessionStep
      try {
        persisted = await withTransaction(pool, async (tx) => {
          const callbackParams = {
            workspaceId: stream.workspaceId,
            botId: bot.id,
            invocationId: session.id,
            claimToken: callbackToken,
          }
          const snapshot = await botRuntimeService.findInvocationForCallback(tx, callbackParams)
          if (!snapshot || snapshot.status !== "claimed" || snapshot.responseStreamId !== session.streamId) {
            throw invocationClaimNotFound()
          }
          await assertStreamWritable(tx, {
            workspaceId: stream.workspaceId,
            streamId: snapshot.responseStreamId,
            principal: { kind: "bot", botId: bot.id },
          })
          const claim = await botRuntimeService.findActiveClaimForUpdateByToken(tx, callbackParams)
          if (!claim || claim.responseStreamId !== snapshot.responseStreamId) {
            throw invocationClaimNotFound()
          }
          const created = await AgentSessionRepository.appendStep(tx, req.workspaceId!, {
            id: data.stepId,
            sessionId: session.id,
            stepType: data.stepType,
            messageId: data.messageId,
            contentCiphertext: data.ciphertext,
            contentEnvelope: data.envelope,
            startedAt: new Date(),
          })
          await AgentSessionRepository.updateCurrentStepType(tx, req.workspaceId!, session.id, data.stepType)
          return created
        })
      } catch (error) {
        await terminalizeBotDenial({
          error,
          session,
          stream,
          botId: bot.id,
          callbackToken,
        })
        throw error
      }

      io.to(`ws:${stream.workspaceId}:agent_session:${session.id}`).emit("agent_session:step:started", {
        sessionId: session.id,
        step: serializeTraceStep(persisted),
      })
      emitBotSealedProgress(io, { stream, session, bot }, persisted)

      res.json({ data: { invocationId: session.id, sessionId: session.id, stepId: persisted.id } })
    },

    /**
     * Finalize one sealed trace step in place when it completes — the HTTP
     * adapter over the shared `recordSealedSteps` write-op (the WS
     * `bot:invocation:sealed-steps` frame drives the same op, so the two
     * transports can never diverge). The external sibling of the enclave's
     * `/steps`.
     */
    async recordBotInvocationSealedStep(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(recordSealedInvocationStepSchema, req.body)
      const result = await botRuntimeWriteOps.recordSealedSteps({
        workspaceId: req.workspaceId!,
        botId: req.botApiKey.botId,
        invocationId: req.params.invocationId,
        callbackToken: req.header(THREA_CALLBACK_TOKEN_HEADER) ?? "",
        steps: [data],
      })
      res.json({
        data: { invocationId: result.invocationId, sessionId: result.sessionId, stepId: result.steps[0].stepId },
      })
    },

    async sendBotInvocationSealedMessage(req: Request, res: Response) {
      const data = validateRequest(sendSealedInvocationMessageSchema, req.body)
      const { session, stream, bot, callbackToken } = await authorizeSealedInvocationCallback(req, {
        acceptCompletedSession: true,
        acceptFailedSession: true,
      })
      assertReplyKeyGeneration(session, data.envelope)

      let message: Message
      try {
        message = await withTransaction(pool, async (tx) => {
          const callbackParams = {
            workspaceId: stream.workspaceId,
            botId: bot.id,
            invocationId: session.id,
            claimToken: callbackToken,
          }
          const snapshot = await botRuntimeService.findInvocationForCallback(tx, callbackParams)
          if (!snapshot || snapshot.responseStreamId !== session.streamId) {
            throw invocationClaimNotFound()
          }
          const [authority] = await resolveLockedStreamAuthorities(tx, {
            workspaceId: stream.workspaceId,
            streamIds: [snapshot.responseStreamId],
            principal: { kind: "bot", botId: bot.id },
          })
          const existing = await findOwnTurnMessageByClientId(tx, {
            workspaceId: stream.workspaceId,
            streamId: snapshot.responseStreamId,
            clientMessageId: data.messageId,
            botId: bot.id,
            sessionId: session.id,
            expectedId: data.messageId,
          })
          if (existing) return existing
          if (snapshot.status !== "claimed" && snapshot.status !== "completed") {
            throw invocationClaimNotFound()
          }
          assertViewerStreamWritable(authority.state)
          // Keep stream, invocation, and session lock order aligned with completion.
          const activeClaim = await botRuntimeService.findActiveClaimForUpdateByToken(tx, callbackParams)
          const claim = activeClaim ?? (await botRuntimeService.findCompletedInvocationForReplay(tx, callbackParams))
          if (!claim || claim.responseStreamId !== snapshot.responseStreamId) {
            throw invocationClaimNotFound()
          }
          const locked = await AgentSessionRepository.findByIdForUpdate(tx, req.workspaceId!, session.id)
          if (activeClaim) assertSessionRunningOrFailed(locked)
          else assertSessionRunningOrCompleted(locked)
          if (locked.personaId !== bot.id) {
            throw new HttpError("Session does not belong to this bot", { status: 403, code: "FORBIDDEN" })
          }
          if (locked.streamId !== claim.responseStreamId) throw invocationClaimNotFound()
          if (!activeClaim) {
            await assertCompletedClaimStillLinked(tx, {
              workspaceId: stream.workspaceId,
              botId: bot.id,
              invocation: claim,
            })
          }
          return (
            await eventService.createMessageForPrincipalInTransaction(
              tx,
              { kind: "bot", botId: bot.id },
              {
                id: data.messageId,
                workspaceId: stream.workspaceId,
                streamId: locked.streamId,
                sessionId: locked.id,
                authorId: bot.id,
                authorType: AuthorTypes.BOT,
                contentJson: E2E_PLACEHOLDER_CONTENT_JSON,
                contentMarkdown: E2E_PLACEHOLDER_CONTENT_MARKDOWN,
                ciphertext: Buffer.from(data.ciphertext, "base64"),
                envelope: data.envelope,
                e2eVersion: 2,
                // Restrict the bot's reach to this scratchpad, mirroring the sealed
                // completion reply; the client-minted id dedupes a redelivered post.
                accessibleStreamIds: [locked.streamId],
                clientMessageId: data.messageId,
                ...(data.attachmentIds && data.attachmentIds.length > 0 && { attachmentIds: data.attachmentIds }),
              }
            )
          ).message
        })
      } catch (error) {
        await terminalizeBotDenial({ error, session, stream, botId: bot.id, callbackToken })
        throw error
      }

      res.json({ data: { messageId: message.id } })
    },

    /**
     * Complete a sealed bot turn — the external sibling of the enclave's
     * `/complete` and the sealed variant of the plaintext `completeBotInvocation`.
     * Unlike the enclave (which streams each reply to `/messages` and acks here),
     * the bot path delivers its single sealed reply inline, exactly as the
     * plaintext bot complete does — only the body is ciphertext the server can't
     * read (INV-E7). In one transaction (INV-7): persist the sealed reply (when
     * present), flip the `bot_invocations` claim, and finalize the session
     * lifecycle (status + the `agent_session:completed` event/outbox), so the
     * claimable set, the message, and the lifecycle event can never diverge. No
     * reply-only trace synthesis (the plaintext floor needs cleartext we don't
     * have); the trace is whatever sealed steps the harness already POSTed. The
     * whole path is dark until `externalSealedDelivery` flips.
     *
     * Two things the plaintext sibling does are deliberately absent: the
     * runtime-command `command:completed` event (a runtime command requires the
     * SESSION_CONTROL capability, and the claim path never seals a session-control
     * invocation — so a sealed completion is never a runtime command), and the
     * `assertManifestAllows` reject-undeclared gate (it keys off the runtime's
     * declared manifest, looked up by `instanceId`, which the header-auth model
     * omits — the sealed grant is the capability proof here).
     */
    async completeBotInvocationSealed(req: Request, res: Response) {
      const data = validateRequest(completeSealedInvocationSchema, req.body)
      let callbackContext: Awaited<ReturnType<typeof authorizeSealedInvocationCallback>>
      try {
        callbackContext = await authorizeSealedInvocationCallback(req, { acceptFailedSession: true })
      } catch (error) {
        if (!req.botApiKey) throw error
        const callbackToken = req.header(THREA_CALLBACK_TOKEN_HEADER) ?? ""
        const replay = await withTransaction(pool, (client) =>
          resolveCompletedInvocationReplay(client, {
            workspaceId: req.workspaceId!,
            botId: req.botApiKey!.botId,
            invocationId: req.params.invocationId,
            claimToken: callbackToken,
          })
        )
        if (!replay || (data.reply ? replay.message?.id !== data.reply.messageId : replay.message !== null)) {
          throw error
        }
        res.json({
          data: {
            invocationId: replay.invocationId,
            sessionId: replay.sessionId,
            messageId: replay.message?.id ?? null,
          },
        })
        return
      }
      const { session, stream, bot, callbackToken } = callbackContext
      if (data.reply) assertReplyKeyGeneration(session, data.reply.envelope)

      let completion:
        | { kind: "completed"; message: Message | null; sessionFinalized: boolean }
        | { kind: "replay"; replay: { invocationId: string; sessionId: string; message: Message | null } }
        | { kind: "stale" }
      try {
        completion = await withTransaction(pool, async (client) => {
          const callbackParams = {
            workspaceId: req.workspaceId!,
            botId: bot.id,
            invocationId: session.id,
            claimToken: callbackToken,
          }
          const snapshot = await botRuntimeService.findInvocationForCallback(client, callbackParams)
          if (!snapshot) throw invocationClaimNotFound()
          if (snapshot.status === "completed") {
            assertSessionRunningOrCompleted(session)
            const replay = await resolveCompletedInvocationReplay(client, callbackParams)
            if (!replay || (data.reply ? replay.message?.id !== data.reply.messageId : replay.message !== null)) {
              throw invocationClaimNotFound()
            }
            return { kind: "replay", replay }
          }

          let authorityLocked = false
          if (data.reply) {
            const [authority] = await resolveLockedStreamAuthorities(client, {
              workspaceId: stream.workspaceId,
              streamIds: [session.streamId],
              principal: { kind: "bot", botId: bot.id },
            })
            const completedInvocation = await botRuntimeService.findCompletedInvocationForReplay(client, callbackParams)
            if (completedInvocation) {
              assertSessionRunningOrCompleted(session)
              const replay = await loadCompletedInvocationReplay(client, completedInvocation, bot.id, callbackToken)
              if (!replay || replay.message?.id !== data.reply.messageId) {
                throw invocationClaimNotFound()
              }
              return { kind: "replay" as const, replay }
            }
            assertViewerStreamWritable(authority.state)
            authorityLocked = true
          }

          // FAILED reaches the write path only after this active claim lock succeeds.
          const claim = await botRuntimeService.findActiveClaimForUpdateByToken(client, callbackParams)
          if (
            claim &&
            !(await botRuntimeService.validateClaimSourceForCompletion(client, claim, data.sourceRevision))
          ) {
            await botRuntimeService.reconcileStaleCompletionInTransaction(client, claim)
            return { kind: "stale" as const }
          }
          if (!claim) {
            assertSessionRunningOrCompleted(session)
            const replay = authorityLocked
              ? await botRuntimeService
                  .findCompletedInvocationForReplay(client, callbackParams)
                  .then((invocation) =>
                    invocation ? loadCompletedInvocationReplay(client, invocation, bot.id, callbackToken) : null
                  )
              : await resolveCompletedInvocationReplay(client, callbackParams)
            if (!replay || (data.reply ? replay.message?.id !== data.reply.messageId : replay.message !== null)) {
              throw invocationClaimNotFound()
            }
            return { kind: "replay", replay }
          }
          if (claim.responseStreamId !== session.streamId) {
            throw invocationClaimNotFound()
          }

          const reply = data.reply
          const message = reply
            ? (
                await eventService.createMessageForPrincipalInTransaction(
                  client,
                  { kind: "bot", botId: bot.id },
                  {
                    id: reply.messageId,
                    workspaceId: stream.workspaceId,
                    streamId: session.streamId,
                    sessionId: session.id,
                    authorId: bot.id,
                    authorType: AuthorTypes.BOT,
                    contentJson: E2E_PLACEHOLDER_CONTENT_JSON,
                    contentMarkdown: E2E_PLACEHOLDER_CONTENT_MARKDOWN,
                    ciphertext: Buffer.from(reply.ciphertext, "base64"),
                    envelope: reply.envelope,
                    e2eVersion: 2,
                    // Restrict the bot's reach to this scratchpad and dedupe a redelivered
                    // completion (one reply per invocation), mirroring the enclave reply.
                    accessibleStreamIds: [session.streamId],
                    clientMessageId: `bot-invocation:${session.id}`,
                    ...(reply.attachmentIds &&
                      reply.attachmentIds.length > 0 && {
                        attachmentIds: reply.attachmentIds,
                      }),
                  }
                )
              ).message
            : null

          const completed = await botRuntimeService.completeInvocationInTransaction(client, {
            ...callbackParams,
            sourceRevision: data.sourceRevision ?? claim.claimedSourceMessageRevision!,
          })
          if (!completed) throw invocationClaimNotFound()

          // Finalize the session lifecycle in the same transaction (INV-7), gated on
          // winning the RUNNING→COMPLETED transition so a raced redelivery can't
          // double-emit. Plaintext-free: counts + timing only.
          const latestSequence = await eventService.getLatestSequence(stream.workspaceId, session.streamId)
          const finalized = await AgentSessionRepository.completeSession(client, req.workspaceId!, session.id, {
            lastSeenSequence: latestSequence ?? 0n,
            responseMessageId: message?.id ?? null,
            sentMessageIds: message ? [message.id] : [],
            recoverFromFailed: true,
          })
          if (!finalized) return { kind: "completed", message, sessionFinalized: false }

          const completedAt = finalized.completedAt ?? new Date()
          const steps = await AgentSessionRepository.findStepsBySession(client, req.workspaceId!, session.id)
          const streamEvent = await StreamEventRepository.insert(client, {
            id: eventId(),
            workspaceId: stream.workspaceId,
            streamId: session.streamId,
            eventType: "agent_session:completed",
            payload: {
              sessionId: session.id,
              stepCount: steps.length,
              messageCount: message ? 1 : 0,
              duration: completedAt.getTime() - finalized.createdAt.getTime(),
              completedAt: completedAt.toISOString(),
            },
            actorId: bot.id,
            actorType: AuthorTypes.BOT,
          })
          await OutboxRepository.insert(client, "agent_session:completed", {
            workspaceId: stream.workspaceId,
            streamId: session.streamId,
            rootStreamId: stream.rootStreamId ?? stream.id,
            event: streamEvent,
          })
          return { kind: "completed", message, sessionFinalized: true }
        })
      } catch (error) {
        await terminalizeBotDenial({ error, session, stream, botId: bot.id, callbackToken })
        throw error
      }

      if (completion.kind === "stale") throw invocationInputStale()
      if (completion.kind === "replay") {
        res.json({
          data: {
            invocationId: completion.replay.invocationId,
            sessionId: completion.replay.sessionId,
            messageId: completion.replay.message?.id ?? null,
          },
        })
        return
      }

      const { message, sessionFinalized } = completion
      // Live-update an open trace dialog (session room) the way the enclave/in-process
      // completes do — the outbox broadcast does not reach the session room, so the
      // dialog wouldn't otherwise transition until a refetch.
      if (sessionFinalized) {
        io.to(`ws:${stream.workspaceId}:agent_session:${session.id}`).emit("agent_session:completed", {
          sessionId: session.id,
        })
        emitAgentActivityEnded(io, {
          workspaceId: stream.workspaceId,
          streamId: stream.id,
          parentStreamId: stream.rootStreamId,
          sessionId: session.id,
          triggerMessageId: session.triggerMessageId,
        })
      }

      res.json({ data: { invocationId: session.id, sessionId: session.id, messageId: message?.id ?? null } })
    },

    async completeBotInvocation(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(completeInvocationSchema, req.body)
      const [bot, runtimePresence] = await Promise.all([
        BotRepository.findById(pool, req.workspaceId!, req.botApiKey.botId),
        botRuntimeService.findPresenceByInstance({
          workspaceId: req.workspaceId!,
          botId: req.botApiKey.botId,
          instanceId: data.instanceId,
        }),
      ])
      const contentMarkdown =
        data.noResponse === true || !data.finalMessageMarkdown ? null : normalizeMessage(data.finalMessageMarkdown)
      if (!bot || (bot.archivedAt && (contentMarkdown || data.sealedReply))) {
        throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
      }
      // Reject-undeclared (INV-11): a runtime that declared a manifest may only
      // emit what it declared. Unenforced for legacy (null-manifest) runtimes.
      const manifest = runtimePresence?.manifest ?? null
      if (contentMarkdown) assertManifestAllows(manifest, "reply")
      if (data.sources && data.sources.length > 0) assertManifestAllows(manifest, "sources")
      const contentJson = contentMarkdown ? parseMarkdown(contentMarkdown, undefined, toEmoji) : null
      const attachmentIds = contentJson ? collectAttachmentReferenceIds(contentJson) : []
      let denialSession: Awaited<ReturnType<typeof AgentSessionRepository.findById>> = null
      const { completed, message, sessionFinalized, synthesizedSteps, replay, stale } = await withTransaction(
        pool,
        async (client) => {
          const callbackParams = {
            workspaceId: req.workspaceId!,
            botId: req.botApiKey!.botId,
            invocationId: req.params.invocationId,
            instanceId: data.instanceId,
            claimToken: data.claimToken,
          }
          const snapshot = await botRuntimeService.findInvocationForCallback(client, callbackParams)
          if (!snapshot) throw invocationClaimNotFound()
          if (snapshot.status === "completed") {
            const replay = await resolveCompletedInvocationReplay(client, callbackParams)
            if (!replay) throw invocationClaimNotFound()
            return { completed: null, message: null, sessionFinalized: false, synthesizedSteps: [], replay }
          }
          denialSession = await AgentSessionRepository.findById(client, req.workspaceId!, snapshot.id)

          let authorityLocked = false
          if (data.sealedReply || contentMarkdown) {
            const [authority] = await resolveLockedStreamAuthorities(client, {
              workspaceId: req.workspaceId!,
              streamIds: [snapshot.responseStreamId],
              principal: { kind: "bot", botId: bot.id },
            })
            const completedInvocation = await botRuntimeService.findCompletedInvocationForReplay(client, callbackParams)
            if (completedInvocation) {
              const replay = await loadCompletedInvocationReplay(client, completedInvocation, bot.id, data.claimToken)
              if (!replay) throw invocationClaimNotFound()
              return { completed: null, message: null, sessionFinalized: false, synthesizedSteps: [], replay }
            }
            assertViewerStreamWritable(authority.state)
            authorityLocked = true
          }

          const claim = await botRuntimeService.findActiveClaimForUpdate(client, callbackParams)
          if (
            claim &&
            !(await botRuntimeService.validateClaimSourceForCompletion(client, claim, data.sourceRevision))
          ) {
            await botRuntimeService.reconcileStaleCompletionInTransaction(client, claim)
            return {
              completed: null,
              message: null,
              sessionFinalized: false,
              synthesizedSteps: [],
              replay: null,
              stale: true as const,
            }
          }
          if (!claim) {
            const replay = authorityLocked
              ? await botRuntimeService
                  .findCompletedInvocationForReplay(client, callbackParams)
                  .then((invocation) =>
                    invocation ? loadCompletedInvocationReplay(client, invocation, bot.id, data.claimToken) : null
                  )
              : await resolveCompletedInvocationReplay(client, callbackParams)
            if (!replay) throw invocationClaimNotFound()
            return { completed: null, message: null, sessionFinalized: false, synthesizedSteps: [], replay }
          }
          if (claim.responseStreamId !== snapshot.responseStreamId) {
            throw invocationClaimNotFound()
          }
          // E2EE-2: a plaintext completion MESSAGE into an E2E stream would break
          // the sealed timeline (sealed replies go to /sealed-complete instead),
          // so reject it loudly — but only when there is content to persist. A
          // `noResponse` completion writes no message row and must work on E2E
          // streams: session-control invocations (e.g. /model acks) are
          // dispatched there with plaintext claims, and blocking their close
          // would strand every one of them in a TTL-recycle loop.
          if (contentMarkdown) await assertNotE2eStream(req.workspaceId!, claim.responseStreamId)
          let message: Message | null = null
          if (data.sealedReply) {
            // Sealed session-control ack: the stream MUST be E2E and the seal MUST
            // bind the current generation, or the row is permanently undecryptable.
            const e2e = await E2eStreamsRepository.getByStreamId(client, req.workspaceId!, claim.responseStreamId)
            if (!e2e) {
              throw new HttpError("A sealed reply requires an E2E stream", {
                status: 400,
                code: "SEALED_REPLY_REQUIRES_E2E_STREAM",
              })
            }
            if (data.sealedReply.envelope.keyGeneration !== e2e.currentKeyGeneration) {
              throw new HttpError(
                `Sealed reply uses key generation ${data.sealedReply.envelope.keyGeneration}; the stream is at ${e2e.currentKeyGeneration}`,
                { status: 400, code: "E2E_WRONG_KEY_GENERATION" }
              )
            }
            message = (
              await eventService.createMessageForPrincipalInTransaction(
                client,
                { kind: "bot", botId: bot.id },
                {
                  id: data.sealedReply.messageId,
                  workspaceId: req.workspaceId!,
                  streamId: claim.responseStreamId,
                  authorId: bot.id,
                  authorType: AuthorTypes.BOT,
                  contentJson: E2E_PLACEHOLDER_CONTENT_JSON,
                  contentMarkdown: E2E_PLACEHOLDER_CONTENT_MARKDOWN,
                  ciphertext: Buffer.from(data.sealedReply.ciphertext, "base64"),
                  envelope: data.sealedReply.envelope,
                  e2eVersion: 2,
                  accessibleStreamIds: [claim.responseStreamId],
                  clientMessageId: `bot-invocation:${claim.id}`,
                }
              )
            ).message
          } else if (contentMarkdown) {
            message = (
              await eventService.createMessageForPrincipalInTransaction(
                client,
                { kind: "bot", botId: bot.id },
                {
                  workspaceId: req.workspaceId!,
                  streamId: claim.responseStreamId,
                  authorId: bot.id,
                  authorType: AuthorTypes.BOT,
                  contentJson: contentJson!,
                  contentMarkdown,
                  attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
                  clientMessageId: `bot-invocation:${claim.id}`,
                  sources: data.sources,
                  metadata: data.metadata,
                }
              )
            ).message
          }
          const completed = await botRuntimeService.completeInvocationInTransaction(client, {
            workspaceId: req.workspaceId!,
            botId: req.botApiKey!.botId,
            invocationId: req.params.invocationId,
            instanceId: data.instanceId,
            claimToken: data.claimToken,
            sourceRevision: data.sourceRevision ?? claim.claimedSourceMessageRevision!,
          })
          if (!completed) throw invocationClaimNotFound()
          const runtimeCommand = parseRuntimeCommandInvocationMetadata(completed.metadata)
          // A summary has nowhere to render without a command chip; dropping it
          // would lose the only account of a reply-less turn (INV-11).
          if (data.summary && !runtimeCommand) {
            throw new HttpError("A summary requires a slash-command invocation", {
              status: 400,
              code: "SUMMARY_WITHOUT_COMMAND",
            })
          }
          if (runtimeCommand) {
            await insertCommandCompletedEvent(client, {
              workspaceId: req.workspaceId!,
              streamId: completed.responseStreamId,
              userId: completed.authorUserId,
              commandId: runtimeCommand.id,
              result: {
                invocationId: completed.id,
                ...(message && { messageId: message.id }),
              },
              ...(data.summary && { summary: data.summary }),
            })
            if (runtimeCommand.name === "done") {
              await botRuntimeService.archiveOwnCommandThread(client, {
                workspaceId: req.workspaceId!,
                botId: req.botApiKey!.botId,
                streamId: completed.responseStreamId,
              })
            }
          }
          const session =
            denialSession ?? (await AgentSessionRepository.findById(client, req.workspaceId!, completed.id))
          // RUNNING is the happy path; FAILED is recoverable here. Reaching this
          // point means the claim was still valid (findActiveClaimForUpdate above
          // succeeded), so the only way the session is FAILED is an orphan
          // false-positive from cleanup's stale-heartbeat scan — the turn really
          // did finish and send its reply, so finalize it COMPLETED rather than
          // leaving the trace stuck red.
          if (session?.status === AgentSessionStatuses.RUNNING || session?.status === AgentSessionStatuses.FAILED) {
            const latestSequence = await eventService.getLatestSequence(req.workspaceId!, completed.responseStreamId)
            const finalizedSession = await AgentSessionRepository.completeSession(
              client,
              req.workspaceId!,
              completed.id,
              {
                lastSeenSequence: latestSequence ?? 0n,
                responseMessageId: message?.id ?? null,
                sentMessageIds: message ? [message.id] : [],
                recoverFromFailed: true,
              }
            )
            if (finalizedSession) {
              let steps = await AgentSessionRepository.findStepsBySession(client, req.workspaceId!, completed.id)
              // Synthesized-trace floor (N-6): a reply-only harness never POSTed
              // /steps, so reconstruct the minimal context_received → message_sent
              // trace in the same transaction — the completed event's stepCount
              // and the rows land together (INV-7).
              let synthesizedSteps: AgentSessionStep[] = []
              if (steps.length === 0 && message && completed.trigger !== "runtime-origin") {
                const author = await UserRepository.findById(client, req.workspaceId!, completed.authorUserId)
                synthesizedSteps = await synthesizeReplyOnlyBotTrace(client, {
                  workspaceId: req.workspaceId!,
                  sessionId: completed.id,
                  trigger: {
                    messageId: completed.sourceMessageId,
                    authorName: author?.name ?? "Unknown",
                    authorType: AuthorTypes.USER,
                    createdAt: completed.createdAt.toISOString(),
                    content: completed.promptMarkdown,
                  },
                  reply: { messageId: message.id, content: contentMarkdown! },
                })
                steps = synthesizedSteps
              }
              const completedAt = finalizedSession.completedAt ?? new Date()
              const streamEvent = await StreamEventRepository.insert(client, {
                id: eventId(),
                workspaceId: req.workspaceId!,
                streamId: completed.responseStreamId,
                eventType: "agent_session:completed",
                payload: {
                  sessionId: completed.id,
                  stepCount: steps.length,
                  messageCount: message ? 1 : 0,
                  duration: completedAt.getTime() - finalizedSession.createdAt.getTime(),
                  completedAt: completedAt.toISOString(),
                },
                actorId: bot.id,
                actorType: AuthorTypes.BOT,
              })
              await OutboxRepository.insert(client, "agent_session:completed", {
                workspaceId: req.workspaceId!,
                streamId: completed.responseStreamId,
                rootStreamId: completed.rootStreamId,
                event: streamEvent,
              })
              return { completed, message, sessionFinalized: true, synthesizedSteps, replay: null }
            }
          }
          return { completed, message, sessionFinalized: false, synthesizedSteps: [], replay: null }
        }
      ).catch(async (error) => {
        const denial = error as { code?: string }
        if (denialSession && (denial.code === "STREAM_READ_ONLY" || denial.code === "STREAM_NOT_FOUND")) {
          const responseStream = await StreamRepository.findById(
            pool,
            denialSession.workspaceId,
            denialSession.streamId
          )
          if (responseStream) {
            await terminalizeBotDenial({
              error,
              session: denialSession,
              stream: responseStream,
              botId: bot.id,
              callbackToken: data.claimToken,
              instanceId: data.instanceId,
            })
          }
        }
        throw error
      })
      if (stale) throw invocationInputStale()
      if (replay) {
        res.json({
          data: {
            invocationId: replay.invocationId,
            message: replay.message ? serializeMessage(replay.message, { authorDisplayName: bot.name }) : null,
          },
          slots: await resolveSlots(req, replay.message ? [replay.message.contentJson] : []),
        })
        return
      }
      // Best-effort live frames for an open trace dialog, emitted after the
      // transaction releases its connection (INV-41) — the durable record is
      // the rows + outbox event committed above. Synthesized steps first, then
      // the terminal status, mirroring a reported run's ordering.
      if (sessionFinalized) {
        try {
          for (const step of synthesizedSteps) {
            io.to(`ws:${req.workspaceId!}:agent_session:${completed.id}`).emit("agent_session:step:completed", {
              sessionId: completed.id,
              step: serializeTraceStep(step),
            })
          }
          io.to(`ws:${req.workspaceId!}:agent_session:${completed.id}`).emit("agent_session:completed", {
            sessionId: completed.id,
          })
          emitAgentActivityEnded(io, {
            workspaceId: req.workspaceId!,
            streamId: completed.responseStreamId,
            parentStreamId: completed.rootStreamId,
            sessionId: completed.id,
            triggerMessageId: completed.sourceMessageId,
          })
        } catch (err) {
          logger.warn({ err, invocationId: completed.id }, "Failed to emit bot invocation completion frames")
        }
      }
      res.json({
        data: {
          invocationId: completed.id,
          message: message ? serializeMessage(message, { authorDisplayName: bot.name }) : null,
        },
        slots: await resolveSlots(req, message ? [message.contentJson] : []),
      })
    },

    async failBotInvocation(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(failInvocationSchema, req.body)
      const { failed, sessionFailed } = await withTransaction(pool, async (client) => {
        const failed = await botRuntimeService.failInvocationInTransaction(client, {
          workspaceId: req.workspaceId!,
          botId: req.botApiKey!.botId,
          invocationId: req.params.invocationId,
          instanceId: data.instanceId,
          claimToken: data.claimToken,
          errorMessage: data.errorMessage,
        })
        if (!failed) throw invocationClaimNotFound()

        const runtimeCommand = parseRuntimeCommandInvocationMetadata(failed.metadata)
        if (runtimeCommand) {
          await insertCommandFailedEvent(client, {
            workspaceId: req.workspaceId!,
            streamId: failed.responseStreamId,
            userId: failed.authorUserId,
            commandId: runtimeCommand.id,
            error: data.errorMessage,
          })
        }

        const session = await AgentSessionRepository.findById(client, req.workspaceId!, failed.id)
        if (!session || session.status !== AgentSessionStatuses.RUNNING) return { failed, sessionFailed: false }
        const stream = await StreamRepository.findById(client, session.workspaceId, session.streamId)
        const sessionFailed = await failSessionWithLifecycleInTransaction(client, session, stream, data.errorMessage)
        return { failed, sessionFailed }
      })
      if (sessionFailed) {
        io.to(`ws:${req.workspaceId!}:agent_session:${failed.id}`).emit("agent_session:failed", {
          sessionId: failed.id,
        })
      }
      emitAgentActivityEnded(io, {
        workspaceId: req.workspaceId!,
        streamId: failed.responseStreamId,
        parentStreamId: failed.rootStreamId,
        sessionId: failed.id,
        triggerMessageId: failed.sourceMessageId,
      })
      res.json({ data: { invocationId: failed.id, status: failed.status } })
    },

    async searchMessages(req: Request, res: Response) {
      const workspaceId = req.workspaceId!

      const { query, semantic, exact, streams, from, type, before, after, limit } = validateRequest(
        publicSearchSchema,
        req.body
      )

      const accessibleStreamIds = await getAccessibleStreamIds(req)

      if (accessibleStreamIds.length === 0) {
        return res.json({ data: [], slots: {} })
      }

      // Replies live in thread streams under the requested streams (INV-62); an
      // unexpanded filter would silently exclude them. A filter that resolves to
      // nothing must return empty, not fall back to an unfiltered search.
      let filterStreamIds: string[] | undefined
      if (streams && streams.length > 0) {
        filterStreamIds = await SearchRepository.expandStreamIdsWithThreads(pool, workspaceId, streams)
        if (filterStreamIds.length === 0) {
          return res.json({ data: [], slots: {} })
        }
      }

      const { results } = await searchService.search({
        workspaceId,
        permissions: { accessibleStreamIds },
        query,
        filters: {
          streamIds: filterStreamIds,
          authorId: from,
          streamTypes: type,
          before: before ? new Date(before) : undefined,
          after: after ? new Date(after) : undefined,
        },
        limit,
        exact,
        skipEmbedding: !semantic,
      })

      await noteSandboxReads(
        req,
        results.map((r) => r.streamId)
      )
      setAuditSubjects(
        res,
        results.map((r) => ({ type: "message", id: r.id }))
      )
      const [authorNames, slots] = await Promise.all([
        resolveAuthorDisplayNames(pool, workspaceId, results),
        resolveSlots(
          req,
          results.map((r) => r.contentJson)
        ),
      ])
      const serialized: WireSearchResult[] = results.map((r) => {
        const name = authorNames.get(r.authorId)
        return {
          ...serializeSearchResult(r),
          ...(name != null && { authorDisplayName: name }),
        }
      })

      res.json({ data: serialized, slots })
    },

    async searchMemos(req: Request, res: Response) {
      const workspaceId = req.workspaceId!

      const { query, exact, streams, memoType, knowledgeType, tags, scope, before, after, limit } = validateRequest(
        searchMemosSchema,
        req.body
      )
      const normalized = normalizeMemoSearchMode(query, exact)
      const accessibleStreamIds = await getAccessibleStreamIds(req)

      if (accessibleStreamIds.length === 0) {
        return res.json({ data: [] })
      }

      // Same expansion as searchMessages: memos captured from thread
      // conversations carry the thread's stream id (INV-62).
      let memoFilterStreamIds: string[] | undefined
      if (streams && streams.length > 0) {
        memoFilterStreamIds = await SearchRepository.expandStreamIdsWithThreads(pool, workspaceId, streams)
        if (memoFilterStreamIds.length === 0) {
          return res.json({ data: [] })
        }
      }

      const results = await memoExplorerService.search({
        workspaceId,
        // A user API key's principal owns its user-scoped memos; a bot key has no
        // user, so user-scoped memos stay invisible to it (roadmap 6.4).
        permissions: {
          accessibleStreamIds,
          userId: req.userApiKey ? req.user!.id : undefined,
          audiences: [memoAudienceForRequest(req, accessibleStreamIds)],
        },
        query: normalized.query,
        exact: normalized.exact,
        filters: {
          streamIds: memoFilterStreamIds,
          memoTypes: memoType,
          knowledgeTypes: knowledgeType,
          tags,
          scope,
          before: before ? new Date(before) : undefined,
          after: after ? new Date(after) : undefined,
        },
        limit,
      })

      setAuditSubjects(
        res,
        results.map((r) => ({ type: "memo", id: r.memo.id }))
      )
      res.json({ data: results.map(serializeMemoSearchResult) })
    },

    async recallMemos(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const { query } = validateRequest(recallMemosSchema, req.body)
      const accessibleStreamIds = await getAccessibleStreamIds(req)
      // Same principal rule as searchMemos: a bot key has no user, so user-scoped
      // memos stay invisible to it.
      const userId = req.userApiKey ? req.user!.id : undefined

      const { outcome, memos } = await preparedRecall.recall({
        workspaceId,
        invokingUserId: userId,
        surface: "public_api",
        query,
        accessibleStreamIds: new Set(accessibleStreamIds),
        memoViewerUserId: userId,
        memoAudience: memoAudienceForRequest(req, accessibleStreamIds),
        asker: undefined,
      })

      setAuditSubjects(
        res,
        memos.map((memo) => ({ type: "memo", id: memo.id }))
      )
      const payload: WireMemoRecall = {
        data: memos.map((memo) => ({
          ...memo,
          createdAt: memo.createdAt.toISOString(),
          earliestSourceAt: memo.earliestSourceAt?.toISOString() ?? null,
          latestSourceAt: memo.latestSourceAt?.toISOString() ?? null,
        })),
        outcome,
      }
      res.json(payload)
    },

    async getMemo(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const memoId = req.params.memoId
      const accessibleStreamIds = await getAccessibleStreamIds(req)

      const memo = await memoExplorerService.getById(workspaceId, memoId, {
        accessibleStreamIds,
        userId: req.userApiKey ? req.user!.id : undefined,
        audiences: [memoAudienceForRequest(req, accessibleStreamIds)],
      })
      if (!memo) {
        throw new HttpError("Memo not found", { status: 404, code: "NOT_FOUND" })
      }

      setAuditSubjects(res, [{ type: "memo", id: memoId }])
      res.json({ data: serializeMemoDetail(memo) })
    },

    async searchAttachments(req: Request, res: Response) {
      const workspaceId = req.workspaceId!

      const { query, streams, contentTypes, limit } = validateRequest(searchAttachmentsSchema, req.body)
      const accessibleStreamIds = await getAccessibleStreamIds(req)
      if (accessibleStreamIds.length === 0) {
        return res.json({ data: [] })
      }

      // Expand to thread descendants (INV-62) before intersecting with access.
      const requestedStreamIds = streams?.length
        ? await SearchRepository.expandStreamIdsWithThreads(pool, workspaceId, streams)
        : null
      const filterStreamIds = requestedStreamIds
        ? requestedStreamIds.filter((streamId) => accessibleStreamIds.includes(streamId))
        : accessibleStreamIds

      if (filterStreamIds.length === 0) {
        return res.json({ data: [] })
      }

      const attachments = await AttachmentRepository.searchWithExtractions(pool, {
        workspaceId,
        streamIds: filterStreamIds,
        query,
        contentTypes,
        safetyStatuses: [AttachmentSafetyStatuses.CLEAN],
        limit,
      })

      await noteSandboxReads(
        req,
        attachments.map((a) => a.streamId)
      )
      setAuditSubjects(
        res,
        attachments.map((a) => ({ type: "attachment", id: a.id }))
      )
      res.json({ data: attachments.map(serializeAttachmentSearchResult) })
    },

    async getAttachment(req: Request, res: Response) {
      const { attachment, viaStreamIds } = await resolveAccessibleAttachment(req, req.params.attachmentId)
      const extraction = await AttachmentExtractionRepository.findByAttachmentId(pool, req.workspaceId!, attachment.id)
      await noteSandboxReads(req, viaStreamIds)

      setAuditSubjects(res, [{ type: "attachment", id: attachment.id }])
      res.json({ data: serializeAttachmentDetail(attachment, extraction) })
    },

    async getAttachmentDownloadUrl(req: Request, res: Response) {
      const { attachment } = await resolveAccessibleAttachment(req, req.params.attachmentId)
      const data: WireAttachmentUrl = {
        url: await attachmentService.getDownloadUrl(attachment),
        expiresIn: 900,
      }

      setAuditSubjects(res, [{ type: "attachment", id: attachment.id }])
      res.json({ data })
    },

    async downloadAttachment(req: Request, res: Response) {
      const { attachment, viaStreamIds } = await resolveAccessibleAttachment(req, req.params.attachmentId)
      await noteSandboxReads(req, viaStreamIds)
      setAuditSubjects(res, [{ type: "attachment", id: attachment.id }])
      const object = await attachmentService.getContent(attachment)

      res.set("Content-Type", attachment.mimeType)
      res.set("Content-Disposition", buildContentDisposition(attachment.filename))
      setUntrustedContentHeaders(res)
      res.set("Cache-Control", "private, no-store")
      if (object.contentLength !== undefined) res.set("Content-Length", String(object.contentLength))

      // pipe() leaves the storage stream open when the client goes away, holding a storage socket.
      res.on("close", () => object.stream.destroy())
      object.stream.on("error", (err) => {
        if (!res.headersSent) {
          // A Content-Length left on an empty 500 keeps the client waiting for the file's bytes.
          res.removeHeader("Content-Length")
          res.removeHeader("Content-Disposition")
          res.status(500).end()
        } else {
          // Content-Length is already on the wire: abort so the client sees a
          // failed transfer, not a truncated 200.
          res.destroy(err)
        }
      })
      object.stream.pipe(res)
    },

    async listStreams(req: Request, res: Response) {
      const { type, query, after: afterCursor, limit, includeArchived } = validateRequest(listStreamsSchema, req.query)
      const showArchived = includeArchived === "true"
      const accessibleStreamIds = await getAccessibleStreamIds(req)

      if (accessibleStreamIds.length === 0) {
        return res.json({ data: [], hasMore: false, cursor: null })
      }

      const cursor = afterCursor ? decodeCursor(afterCursor) : undefined

      const streams = await StreamRepository.listByIds(pool, req.workspaceId!, accessibleStreamIds, {
        types: type,
        query,
        limit: limit + 1,
        cursorCreatedAt: cursor?.sortKey,
        cursorId: cursor?.id,
        includeArchived: showArchived,
      })

      const hasMore = streams.length > limit
      const page = hasMore ? streams.slice(0, limit) : streams

      const parentStreamMap = await resolveParentStreams(pool, req.workspaceId!, page)
      await noteSandboxReads(req, [...page.map((s) => s.id), ...parentStreamMap.keys()])

      const archivedIds = await archivedStreamIdsOnPage(
        req.workspaceId!,
        page.map((s) => s.id),
        showArchived
      )
      const lastStream = page[page.length - 1]
      res.json({
        data: page.map((s) => {
          const parentStream = s.parentStreamId ? parentStreamMap.get(s.parentStreamId) : undefined
          return serializeStream(s, archivedIds.has(s.id), parentStream ? { parentStream } : undefined)
        }),
        hasMore,
        cursor: lastStream ? encodeCursor(lastStream.createdAt, lastStream.id) : null,
      })
    },

    async getStream(req: Request, res: Response) {
      const streamId = req.params.streamId

      await assertStreamAccessible(req, streamId)

      const stream = await StreamRepository.findById(pool, req.workspaceId!, streamId)
      if (!stream) {
        throw new HttpError("Stream not found", { status: 404, code: "NOT_FOUND" })
      }

      await noteSandboxReads(req, [stream.id, stream.parentStreamId])
      res.json({ data: serializeStream(stream, await isEffectivelyArchived(stream), await displayNameContext(stream)) })
    },

    async updateStream(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const streamId = req.params.streamId

      const { description } = validateRequest(updateStreamSchema, req.body)
      await assertStreamAccessible(req, streamId)

      // Attribute the change (drives the `description_set` timeline event):
      // user keys act as the key owner, workspace keys as the bot. Descriptions
      // are plaintext metadata (never sealed), so unlike message send there's no
      // E2E gate — a description carries no ciphertext.
      let actorId: string
      let actorType: AuthorType
      if (req.userApiKey) {
        actorId = req.user!.id
        actorType = AuthorTypes.USER
      } else if (req.botApiKey) {
        const bot = await BotRepository.findById(pool, workspaceId, req.botApiKey.botId)
        if (!bot || bot.archivedAt) {
          throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
        }
        actorId = bot.id
        actorType = AuthorTypes.BOT
      } else {
        throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
      }

      const updated = await streamService.updateStream(
        streamId,
        { description, actorId, actorType },
        { workspaceId, principal: apiKeyPrincipal(req) }
      )
      if (!updated || updated.archivedAt) {
        throw new HttpError("Stream not found", { status: 404, code: "NOT_FOUND" })
      }

      // The service refuses the update unless the stream is writable, so the row it returns is never archived.
      res.json({ data: serializeStream(updated, false, await displayNameContext(updated)) })
    },

    archiveStream: setStreamArchived(true),
    unarchiveStream: setStreamArchived(false),

    async listStreamE2eKeyWraps(req: Request, res: Response) {
      const streamId = req.params.streamId
      await assertStreamAccessible(req, streamId)

      // Threads inherit the root's key and hold no e2e_streams row of their
      // own (INV-62), so a thread id lands on STREAM_NOT_E2E from the service.
      // The stream's `rootStreamId` is what a caller asks for instead.
      const { currentKeyGeneration, ownerUserId, wraps } = await streamService.listE2eKeyWraps(
        req.workspaceId!,
        streamId
      )
      const body: WireStreamE2eKeyWraps = { currentKeyGeneration, ownerUserId, wraps }
      res.json({ data: body })
    },

    async listMembers(req: Request, res: Response) {
      const streamId = req.params.streamId
      const workspaceId = req.workspaceId!

      const { after: afterCursor, limit } = validateRequest(listMembersSchema, req.query)

      await assertStreamAccessible(req, streamId)

      const cursor = afterCursor ? decodeCursor(afterCursor) : undefined

      const members = await StreamMemberRepository.listPaginated(pool, workspaceId, streamId, {
        limit: limit + 1,
        cursorJoinedAt: cursor?.sortKey,
        cursorMemberId: cursor?.id,
      })

      const hasMore = members.length > limit
      const page = hasMore ? members.slice(0, limit) : members

      const memberIds = page.map((m) => m.memberId)
      const users = memberIds.length > 0 ? await UserRepository.findByIds(pool, workspaceId, memberIds) : []
      const userMap = new Map(users.map((u) => [u.id, u]))

      const data: WireMember[] = page
        .filter((m) => userMap.has(m.memberId))
        .map((m) => {
          const user = userMap.get(m.memberId)!
          return {
            userId: m.memberId,
            name: user.name,
            slug: user.slug,
            ...(user.avatarUrl != null && { avatarUrl: user.avatarUrl }),
            joinedAt: m.joinedAt.toISOString(),
          }
        })

      const lastMember = page[page.length - 1]
      res.json({
        data,
        hasMore,
        cursor: lastMember ? encodeCursor(lastMember.joinedAt, lastMember.memberId) : null,
      })
    },

    async listMessages(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const streamId = req.params.streamId

      const result = listMessagesSchema.safeParse(req.query)
      if (!result.success) {
        const flat = z.flattenError(result.error)
        return res.status(400).json({
          error: flat.formErrors.length > 0 ? flat.formErrors[0] : "Validation failed",
          details: flat.fieldErrors,
        })
      }

      const { before, after, limit } = result.data

      await assertStreamAccessible(req, streamId)

      const messages = await eventService.getMessages(workspaceId, streamId, {
        limit: limit + 1,
        beforeSequence: before ? BigInt(before) : undefined,
        afterSequence: after ? BigInt(after) : undefined,
      })

      const hasMore = messages.length > limit
      if (messages.length > 0) await noteSandboxReads(req, [streamId])
      // afterSequence returns ASC from DB — extra probe is at the tail.
      // beforeSequence/default return DESC then reverse to ASC — extra probe is at the head.
      let page = messages
      if (hasMore) {
        page = after ? messages.slice(0, limit) : messages.slice(-limit)
      }

      setAuditSubjects(
        res,
        page.length > 0
          ? [
              {
                type: "stream",
                id: streamId,
                fromSeq: Number(page[0].sequence),
                toSeq: Number(page[page.length - 1].sequence),
              },
            ]
          : [{ type: "stream", id: streamId }]
      )
      const pageMessageIds = page.map((m) => m.id)
      const [authorNames, threadMap, attachmentsByMessage, slots] = await Promise.all([
        resolveAuthorDisplayNames(pool, req.workspaceId!, page),
        StreamRepository.findThreadsForMessageIds(pool, req.workspaceId!, streamId, pageMessageIds),
        AttachmentRepository.findByMessageIds(pool, req.workspaceId!, pageMessageIds),
        resolveSlots(
          req,
          page.map((m) => m.contentJson)
        ),
      ])

      res.json({
        data: page.map((m) =>
          serializeMessage(m, {
            authorDisplayName: authorNames.get(m.authorId) ?? null,
            threadStreamId: threadMap.get(m.id) ?? null,
            attachments: attachmentsByMessage.get(m.id) ?? [],
          })
        ),
        hasMore,
        slots,
      })
    },

    /**
     * Cursor-paginated conversation feed. User keys reuse the board feed's
     * SQL access predicate (INV-62); bot keys filter by the bot's readable
     * roots (public streams + channel grants).
     */
    async listConversations(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const { streamId, status, after, limit, includeArchived } = validateRequest(listConversationsSchema, req.query)
      const showArchived = includeArchived === "true"

      let scopeRootIds: string[] | undefined
      if (streamId) {
        await assertStreamAccessible(req, streamId)
        const stream = await StreamRepository.findById(pool, workspaceId, streamId)
        if (!stream) {
          throw new HttpError("Stream not found", { status: 404, code: "NOT_FOUND" })
        }
        scopeRootIds = [stream.rootStreamId ?? stream.id]
      }

      const decoded = after ? decodeCursor(after) : undefined
      const cursor = decoded ? { lastActivityAt: decoded.sortKey.toISOString(), id: decoded.id } : undefined

      let rows: Conversation[]
      if (req.userApiKey) {
        rows = await ConversationBoardRepository.findByWorkspaceForViewer(pool, workspaceId, req.user!.id, {
          status,
          scopeStreamIds: scopeRootIds,
          limit: limit + 1,
          cursor,
          showArchived,
        })
      } else if (req.botApiKey) {
        const rootIds =
          scopeRootIds ?? (await botChannelService.getAccessibleStreamIdsForBot(workspaceId, req.botApiKey.botId))
        rows = await ConversationBoardRepository.findByWorkspaceForRoots(pool, workspaceId, rootIds, {
          status,
          limit: limit + 1,
          cursor,
          showArchived,
        })
      } else {
        throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
      }

      const hasMore = rows.length > limit
      const page = hasMore ? rows.slice(0, limit) : rows
      const streamsById = await resolveConversationStreams(pool, req.workspaceId!, page)
      const archivedIds = await archivedStreamIdsOnPage(workspaceId, [...streamsById.keys()], showArchived)
      const last = page[page.length - 1]

      res.json({
        data: page.map((conversation) =>
          serializeConversation(
            conversation,
            streamsById.get(conversation.streamId),
            archivedIds.has(conversation.streamId)
          )
        ),
        hasMore,
        cursor: last ? encodeCursor(last.lastActivityAt, last.id) : null,
      })
    },

    async getConversation(req: Request, res: Response) {
      const conversation = await resolveAccessibleConversation(req, req.params.conversationId)
      const streamsById = await resolveConversationStreams(pool, req.workspaceId!, [conversation])
      const stream = streamsById.get(conversation.streamId)
      const archived = stream !== undefined && (await isEffectivelyArchived(stream))
      res.json({ data: serializeConversation(conversation, stream, archived) })
    },

    /**
     * The conversation's member messages, chronological, cursor-paginated.
     * Membership is bounded (one conversation's `message_ids`), so the page is
     * cut in memory after one batch fetch rather than paginated in SQL.
     */
    async listConversationMessages(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const { after, limit } = validateRequest(listConversationMessagesSchema, req.query)
      const conversation = await resolveAccessibleConversation(req, req.params.conversationId)

      const members = await conversationService.getMessages(workspaceId, conversation.id)
      const sorted = members
        .filter((m) => !m.deletedAt)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1))

      const cursor = after ? decodeCursor(after) : undefined
      const remaining = cursor
        ? sorted.filter(
            (m) =>
              m.createdAt.getTime() > cursor.sortKey.getTime() ||
              (m.createdAt.getTime() === cursor.sortKey.getTime() && m.id > cursor.id)
          )
        : sorted
      const page = remaining.slice(0, limit)
      const hasMore = remaining.length > limit

      // A conversation can span its root and that root's threads, so thread
      // lookups group by each message's own stream.
      const byStream = new Map<string, string[]>()
      for (const m of page) {
        const ids = byStream.get(m.streamId) ?? []
        ids.push(m.id)
        byStream.set(m.streamId, ids)
      }
      const pageMessageIds = page.map((m) => m.id)
      const [authorNames, threadMaps, attachmentsByMessage, slots] = await Promise.all([
        resolveAuthorDisplayNames(pool, workspaceId, page),
        Promise.all(
          [...byStream.entries()].map(([sid, ids]) =>
            StreamRepository.findThreadsForMessageIds(pool, workspaceId, sid, ids)
          )
        ),
        AttachmentRepository.findByMessageIds(pool, workspaceId, pageMessageIds),
        resolveSlots(
          req,
          page.map((m) => m.contentJson)
        ),
      ])
      const threadMap = new Map(threadMaps.flatMap((m) => [...m.entries()]))
      const lastMessage = page[page.length - 1]

      res.json({
        data: page.map((m) =>
          serializeMessage(m, {
            authorDisplayName: authorNames.get(m.authorId) ?? null,
            threadStreamId: threadMap.get(m.id) ?? null,
            attachments: attachmentsByMessage.get(m.id) ?? [],
          })
        ),
        hasMore,
        cursor: lastMessage ? encodeCursor(lastMessage.createdAt, lastMessage.id) : null,
        slots,
      })
    },

    /**
     * Find messages by metadata (AND-containment), scoped to streams accessible
     * to this API key. Intended for dedup flows — e.g. "has a message already
     * been posted for this GitHub PR event?".
     */
    async findMessagesByMetadata(req: Request, res: Response) {
      const workspaceId = req.workspaceId!

      const { metadata, streamId, limit } = validateRequest(findMessagesByMetadataSchema, req.body)

      const accessibleStreamIds = await getAccessibleStreamIds(req)
      if (accessibleStreamIds.length === 0) {
        return res.json({ data: [], slots: {} })
      }

      const messages = await eventService.findByMetadata({
        workspaceId,
        streamIds: accessibleStreamIds,
        filter: metadata,
        streamId,
        limit,
      })

      if (messages.length === 0) {
        return res.json({ data: [], slots: {} })
      }

      const [authorNames, slots] = await Promise.all([
        resolveAuthorDisplayNames(pool, workspaceId, messages),
        resolveSlots(
          req,
          messages.map((m) => m.contentJson)
        ),
      ])

      setAuditSubjects(
        res,
        messages.map((m) => ({ type: "message", id: m.id }))
      )
      res.json({
        data: messages.map((m) => serializeMessage(m, { authorDisplayName: authorNames.get(m.authorId) ?? null })),
        slots,
      })
    },

    /**
     * Send a message. User-scoped keys send as the user, bot keys as the bot entity;
     * both record the key in sentVia. A body may be plaintext `content` or a
     * client-sealed `sealed` payload; which one the stream demands is INV-E1.
     */
    async sendMessage(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const streamId = req.params.streamId

      const { content, sealed, clientMessageId, metadata, conversation } = validateRequest(sendMessageSchema, req.body)

      await eventService.assertStreamWritableForPrincipal(apiKeyPrincipal(req), workspaceId, streamId)
      await assertE2eMatchesStream(workspaceId, streamId, sealed != null)

      // A sealed body is opaque: nothing to normalize, no inline references to
      // gate, and the stored projection is the placeholder plaintext consumers
      // short-circuit on. `e2eVersion` comes off the envelope rather than a
      // third wire field that could disagree with it (INV-33).
      const body: KeyMessageBody = sealed
        ? {
            contentJson: E2E_PLACEHOLDER_CONTENT_JSON,
            contentMarkdown: E2E_PLACEHOLDER_CONTENT_MARKDOWN,
            ciphertext: Buffer.from(sealed.ciphertext, "base64"),
            envelope: sealed.envelope,
            e2eVersion: sealed.envelope.v,
          }
        : plaintextMessageBody(content!)

      const sent = await createMessageAsKey({ pool, eventService }, req, {
        streamId,
        body,
        clientMessageId,
        metadata,
        conversation,
      })

      res.status(201).json({
        data: sent.data,
        ...(sent.conversationId && { conversationId: sent.conversationId }),
        slots: await resolveSlots(req, [sent.message.contentJson]),
      })
    },

    async updateMessage(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const messageId = req.params.messageId

      const result = updateMessageSchema.safeParse(req.body)
      if (!result.success) {
        return res.status(400).json({
          error: "Validation failed",
          details: z.flattenError(result.error).fieldErrors,
        })
      }

      const { content } = result.data
      const { message: existing, actorId, actorType, displayName } = await resolveMessageMutation(messageId, req)

      const contentMarkdown = normalizeMessage(content)
      const contentJson = parseMarkdown(contentMarkdown, undefined, toEmoji)
      // Refresh attachment_references projection to match the new contentJson
      // (INV-7) — same derivation as the user UI handler and the agent adapter.
      const attachmentIds = collectAttachmentReferenceIds(contentJson)

      const updated = await eventService.editMessageForPrincipal(
        actorType === AuthorTypes.BOT ? { kind: "bot", botId: actorId } : { kind: "user", userId: actorId },
        {
          workspaceId,
          messageId,
          streamId: existing?.streamId ?? "stream_missing",
          contentJson,
          contentMarkdown,
          actorId,
          actorType,
          attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
        }
      )

      if (!updated) {
        throw new HttpError("Message not found or was deleted", { status: 404, code: "NOT_FOUND" })
      }

      const [thread, slots] = await Promise.all([
        StreamRepository.findByAnchor(pool, req.workspaceId!, updated.streamId, messageId),
        resolveSlots(req, [updated.contentJson]),
      ])
      res.json({
        data: serializeMessage(updated, {
          authorDisplayName: displayName,
          threadStreamId: thread?.id ?? null,
        }),
        slots,
      })
    },

    async deleteMessage(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const messageId = req.params.messageId

      const { message: existing, actorId, actorType } = await resolveMessageMutation(messageId, req)

      const deleted = await eventService.deleteMessageForPrincipal(
        actorType === AuthorTypes.BOT ? { kind: "bot", botId: actorId } : { kind: "user", userId: actorId },
        {
          workspaceId,
          messageId,
          streamId: existing?.streamId ?? "stream_missing",
          actorId,
          actorType,
        }
      )

      if (!deleted) {
        throw new HttpError("Message not found or was deleted", { status: 404, code: "NOT_FOUND" })
      }

      res.status(204).send()
    },

    async addMessageReaction(req: Request, res: Response) {
      const message = await eventService.addReactionForPrincipal(
        apiKeyPrincipal(req),
        await resolveMessageReaction(req, "add")
      )
      if (!message) throw new HttpError("Message not found or was deleted", { status: 404, code: "NOT_FOUND" })
      res.status(204).send()
    },

    async removeMessageReaction(req: Request, res: Response) {
      const message = await eventService.removeReactionForPrincipal(
        apiKeyPrincipal(req),
        await resolveMessageReaction(req, "remove")
      )
      if (!message) throw new HttpError("Message not found or was deleted", { status: 404, code: "NOT_FOUND" })
      res.status(204).send()
    },

    async listUsers(req: Request, res: Response) {
      const workspaceId = req.workspaceId!

      const { query, after: afterCursor, limit } = validateRequest(listUsersSchema, req.query)

      // Cursor pagination disabled when query is provided (relevance ordering)
      const cursor = !query && afterCursor ? decodeCursor(afterCursor) : undefined

      const users = await UserRepository.listByWorkspace(
        pool,
        workspaceId,
        {
          viewer: req.user ? { kind: "user", userId: req.user.id } : { kind: "workspace" },
          purpose: PeoplePurposes.TARGETABLE,
        },
        {
          query,
          limit: limit + 1,
          cursorJoinedAt: cursor?.sortKey,
          cursorId: cursor?.id,
        }
      )

      const hasMore = users.length > limit
      const page = hasMore ? users.slice(0, limit) : users

      const lastUser = page[page.length - 1]
      res.json({
        data: page.map(serializeUser),
        hasMore,
        cursor: !query && lastUser ? encodeCursor(lastUser.joinedAt, lastUser.id) : null,
      })
    },

    async listEmojis(req: Request, res: Response) {
      const { type, query, after, limit } = validateRequest(listEmojisSchema, req.query)
      // The cursor is the last returned shortcode: shortcodes are unique across
      // native and custom emoji, so they order the combined list totally.
      const cursor = after && stripEmojiColons(after)

      const matches = (await findEmoji(req.workspaceId!, type, query))
        .filter((entry) => !cursor || entry.shortcode > cursor)
        .sort(byShortcode)

      const page = matches.slice(0, limit)
      const hasMore = matches.length > limit
      res.json({
        data: page.map(serializeEmoji),
        hasMore,
        cursor: hasMore ? page[page.length - 1]!.shortcode : null,
      })
    },

    async listMyMostUsedEmojis(req: Request, res: Response) {
      if (!req.userApiKey || !req.user) {
        throw new HttpError("Most-used emoji are a person's own; a bot key has none", {
          status: 403,
          code: "USER_KEY_REQUIRED",
        })
      }
      const { type, query, limit } = validateRequest(listMyMostUsedEmojisSchema, req.query)

      const [weights, entries] = await Promise.all([
        EmojiUsageRepository.getWeights(pool, req.workspaceId!, req.user.id),
        findEmoji(req.workspaceId!, type, query),
      ])
      // Usage is recorded under the shortcode as written, and `aliases` lists every shortcode of an entry.
      const weightOf = (entry: EmojiEntry) => entry.aliases.reduce((sum, alias) => sum + (weights[alias] ?? 0), 0)
      const ranked = entries
        .filter((entry) => weightOf(entry) > 0)
        .sort((a, b) => weightOf(b) - weightOf(a) || byShortcode(a, b))

      res.json({ data: ranked.slice(0, limit).map(serializeEmoji) })
    },

    /**
     * Returns the authenticated principal. Used by clients (e.g. the OpenClaw
     * channel plugin) to verify their key and discover their identity after
     * pairing. No scope required — being authenticated is sufficient.
     */
    async getMe(req: Request, res: Response) {
      const workspaceId = req.workspaceId!

      // Version introspection for agents: the key's pin (null = unpinned,
      // tracks current), what this request resolved to (req.apiVersion, set by
      // the version gate), and the full supported list.
      const apiVersion = {
        pinned: req.userApiKey ? req.userApiKey.apiVersion : (req.botApiKey?.apiVersion ?? null),
        resolved: req.apiVersion ?? CURRENT_API_VERSION,
        current: CURRENT_API_VERSION,
        supported: [...API_VERSIONS],
      }

      if (req.userApiKey) {
        const user = req.user!
        res.json({
          data: {
            kind: "user",
            workspaceId,
            userId: user.id,
            apiVersion,
          },
        })
        return
      }

      if (req.botApiKey) {
        const bot = await BotRepository.findById(pool, workspaceId, req.botApiKey.botId)
        if (!bot) {
          throw new HttpError("Bot not found", { status: 404, code: "NOT_FOUND" })
        }
        res.json({
          data: {
            kind: "bot",
            workspaceId,
            botId: bot.id,
            botType: bot.type,
            traits: bot.traits,
            ownerUserId: bot.ownerUserId,
            apiVersion,
          },
        })
        return
      }

      throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
    },

    /**
     * For user-scoped keys: returns the authenticated user's personal bots,
     * optionally filtered by trait. Frontend uses this to enumerate
     * "New scratchpad with <bot>" quick-switcher commands.
     *
     * Bot-scoped keys get 403 — bots don't own bots.
     */
    async listMyBots(req: Request, res: Response) {
      if (req.botApiKey) {
        throw new HttpError("Bot keys cannot list personal bots", { status: 403, code: "FORBIDDEN" })
      }
      if (!req.userApiKey) {
        throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
      }

      const workspaceId = req.workspaceId!
      const userId = req.user!.id

      const query = validateRequest(listMyBotsSchema, req.query)
      const traits = query.traits ? [query.traits] : []

      const bots = await BotRepository.listByOwner(pool, workspaceId, userId, { traits })
      res.json({ data: bots.map(serializeBot) })
    },

    /**
     * The calling user's own active key, private half included. The bundle is
     * sealed under the user's passphrase and the server has never held the KEK,
     * so this is the one route that lets a client holding only an API key and a
     * passphrase recover the private key on a machine that has never run the
     * web app.
     *
     * Bot-scoped keys get 403 — a bot has its own BIK and reaches an owner's
     * public half through the bot-runtime route, never the sealed private one.
     */
    async getMyE2eKey(req: Request, res: Response) {
      if (req.botApiKey) {
        throw new HttpError("Bot keys have no user encryption key", { status: 403, code: "FORBIDDEN" })
      }
      if (!req.userApiKey) {
        throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
      }
      const key = await UserE2eKeysRepository.getActiveByUser(pool, req.workspaceId!, req.user!.id)
      if (!key) {
        throw new HttpError("E2E key not set up", { status: 404, code: "E2E_KEY_NOT_FOUND" })
      }
      res.json({
        data: {
          keyId: key.keyId,
          publicKey: key.publicKey.toString("base64"),
          encryptedPrivateBundle: key.encryptedPrivateBundle.toString("base64"),
          kdfSalt: key.kdfSalt.toString("base64"),
          kdfParams: key.kdfParams,
          createdAt: key.createdAt.toISOString(),
        },
      })
    },

    async listLabels(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const actor = await resolveLabelActor(req, pool)
      const [labels, assignments] = await Promise.all([
        labelService.listForActor(workspaceId, actor.id),
        labelAssignmentService.listForViewer(workspaceId, actor),
      ])
      res.json({
        data: {
          labels: labels.map(serializeLabel),
          assignments: assignments.map(serializeLabelAssignment),
        },
      })
    },

    async createLabel(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const actor = await resolveLabelActor(req, pool)
      const body = validateRequest(createLabelSchema, req.body)
      const label = await labelService.upsertByName({
        workspaceId,
        actor,
        name: body.name,
        color: body.color,
        emoji: body.emoji,
        description: body.description,
      })
      res.status(201).json({ data: serializeLabel(label) })
    },

    async updateLabel(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const actor = await resolveLabelActor(req, pool)
      const { labelId } = validateRequest(labelIdParamSchema, req.params)
      const body = validateRequest(updateLabelSchema, req.body)
      const label = await labelService.update({
        workspaceId,
        actor,
        labelId,
        name: body.name,
        color: body.color,
        emoji: body.emoji,
        description: body.description,
      })
      res.json({ data: serializeLabel(label) })
    },

    async deleteLabel(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const actor = await resolveLabelActor(req, pool)
      const { labelId } = validateRequest(labelIdParamSchema, req.params)
      await labelService.archive({ workspaceId, actor, labelId })
      res.status(204).end()
    },

    async assignLabel(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const actor = await resolveLabelActor(req, pool)
      const body = validateRequest(assignLabelByNameSchema, req.body)
      const { label, assignment } = await labelAssignmentService.assignByName({
        workspaceId,
        actor,
        name: body.name,
        color: body.color,
        emoji: body.emoji,
        description: body.description,
        resourceType: body.resourceType,
        resourceId: body.resourceId,
      })
      res.status(201).json({ data: { label: serializeLabel(label), assignment: serializeLabelAssignment(assignment) } })
    },

    async unassignLabel(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const actor = await resolveLabelActor(req, pool)
      const query = validateRequest(unassignLabelByNameSchema, req.query)
      await labelAssignmentService.unassignByName({
        workspaceId,
        actor,
        name: query.name,
        resourceType: query.resourceType,
        resourceId: query.resourceId,
      })
      res.status(204).end()
    },
  }
}
