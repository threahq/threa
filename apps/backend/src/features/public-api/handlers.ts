import { z } from "zod"
import type { Request, Response } from "express"
import type { Pool, PoolClient } from "pg"
import type { Server } from "socket.io"
import { AccessLogService, setAuditSubjects } from "../access-log"
import { principalHasPermission } from "../../middleware/workspace-permission"
import { decodeKeysetCursor, encodeKeysetCursor } from "../../lib/keyset-cursor"
import { resolveUserAccessibleStreamIds, SearchRepository } from "../search"
import { type BotChannelService } from "../api-keys"
import {
  MessageRepository,
  MessageWindows,
  type CreateMessageParams,
  type EventService,
  type Message,
} from "../messaging"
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
import { PeoplePurposes, UserRepository, type ClaimedUser } from "../workspaces"
import { StreamNotFoundError } from "../../lib/errors"
import {
  ConversationRepository,
  normalizeMemoSearchMode,
  recallMemosSchema,
  searchMemosSchema,
  serializeMemoDetail,
  serializeMemoRecall,
  serializeMemoSearchResult,
  serializeSearchResult,
  type Conversation,
  type MemoAudience,
  type MemoExplorerService,
  type PreparedRecall,
  type SearchService,
} from "@threahq/memory"
import { ConversationBoardRepository, ConversationService } from "../conversations"
import {
  E2eStreamActorsRepository,
  E2eStreamsRepository,
  StreamE2eKeyWrapsRepository,
  resolveSealingContext,
} from "../e2e-streams"
import { UserE2eKeysRepository, UserE2eKeysService } from "../user-e2e-keys"
import { isSandboxStreamReadable, recordSandboxReads, sandboxReadableStreamIds } from "../sandboxes"
import { failSessionWithLifecycleInTransaction, PersonaRepository } from "../agents"
import {
  AttachmentExtractionRepository,
  AttachmentRepository,
  buildContentDisposition,
  buildUploadParams,
  e2eUploadFlagSchema,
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
import { BotRepository, serializeBot, type Bot } from "./bot-repository"
import {
  AgentSessionStatuses,
  AttachmentSafetyStatuses,
  AuthorTypes,
  LabelActorTypes,
  type Label,
  type LabelActor,
  type LabelAssignment,
  BotInvocationTriggers,
  MemoryModes,
  StreamTypes,
  streamCapabilities,
  E2E_PLACEHOLDER_CONTENT_MARKDOWN,
  ATTACHMENT_SINGLE_REQUEST_MAX_BYTES,
  THREA_CALLBACK_TOKEN_HEADER,
  sentViaApiKey,
  signUploadPartsSchema,
  WORKSPACE_PERMISSION_SCOPES,
  type AuthorType,
  type JSONContent,
  type SealedTurnContext,
} from "@threahq/types"
import {
  BotRuntimeService,
  RuntimeE2eKeysRepository,
  assertManifestAllows,
  postBotRuntimeNotice,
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
import { decodeCursor, encodeCursor, HttpError, isUniqueViolation, validateRequest } from "@threahq/backend-common"
import { invalidTimezone, invocationClaimNotFound, invocationInputStale } from "./errors"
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
import { isMessageId } from "@threahq/record"
import { randomUUID } from "crypto"
import { attachmentId as generateAttachmentId, eventId } from "../../lib/id"
import { withTransaction } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { logger } from "../../lib/logger"
import { setUntrustedContentHeaders } from "../../lib/untrusted-content"
import {
  AgentSessionRepository,
  hashCallbackToken,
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
import { serializeTraceStep, synthesizeReplyOnlyBotTrace } from "./trace-steps"
import { createBotRuntimeWriteOps } from "./runtime-write-ops"
import { listMyBotsSchema } from "./schemas"
import { actingUser, apiKeyPrincipal, requireActingUser } from "./principal"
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
  getStreamConversationMapSchema,
  listConversationMessagesSchema,
  sendMessageSchema,
  updateMessageSchema,
  messageReactionParamsSchema,
  updateStreamSchema,
  createStreamSchema,
  addStreamMemberSchema,
  userIdParamSchema,
  listMembersSchema,
  listUsersSchema,
  listEmojisSchema,
  listMyMostUsedEmojisSchema,
  searchAttachmentsSchema,
  findMessagesByMetadataSchema,
  upsertPresenceSchema,
  createRuntimeSessionSchema,
  renameRuntimeSessionSchema,
  rebindRuntimeSessionSchema,
  endRuntimeSessionSchema,
  listStartableRuntimeSessionsSchema,
  failRuntimeSessionStartSchema,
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
  listAuditEventsSchema,
} from "./schemas"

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

function requireStreamMembershipUser(req: Request): ClaimedUser {
  return requireActingUser(req, "create streams or change their members")
}

function isFanoutEnvelope(envelope: unknown): boolean {
  return (
    typeof envelope === "object" &&
    envelope !== null &&
    Array.isArray((envelope as { recipients?: unknown }).recipients)
  )
}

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

export function plaintextMessageBody(content: string): KeyMessageBody {
  const contentMarkdown = normalizeMessage(content)
  const contentJson = parseMarkdown(contentMarkdown, undefined, toEmoji)
  const attachmentIds = collectAttachmentReferenceIds(contentJson)
  return { contentJson, contentMarkdown, attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined }
}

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

  const user = actingUser(req)
  if (user) {
    const { message, conversationId } = await eventService.createMessageForPrincipalReturningConversation(
      { kind: "user", userId: user.id },
      {
        workspaceId,
        streamId,
        authorId: user.id,
        authorType: AuthorTypes.USER,
        ...body,
        ...rest,
        sentVia: req.userApiKey ? sentViaApiKey(req.userApiKey.id) : undefined,
      }
    )
    return { message, data: serializeMessage(message, { authorDisplayName: user.name }), conversationId }
  }

  if (req.botApiKey) {
    const bot = await BotRepository.findById(pool, workspaceId, req.botApiKey.botId)
    if (!bot || bot.archivedAt) {
      throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
    }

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

function publicTopicSummary(topicSummary: string | null, anchorStream: Stream | undefined): string | null {
  if (anchorStream?.type !== StreamTypes.SCRATCHPAD) return topicSummary
  return anchorStream.e2eEnabled ? null : anchorStream.displayName
}

function serializeConversation(
  conversation: Conversation,
  stream: Stream | undefined,
  archived: boolean
): WireConversation {
  const rootStreamId = stream?.rootStreamId ?? stream?.id ?? conversation.streamId
  return {
    id: conversation.id,
    streamId: conversation.streamId,
    rootStreamId,
    topicSummary: publicTopicSummary(conversation.topicSummary, stream),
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

async function resolveLabelActor(req: Request, pool: Pool): Promise<LabelActor> {
  const user = actingUser(req)
  if (user) return { type: LabelActorTypes.USER, id: user.id }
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

const CLAIM_CONTEXT_MAX_MESSAGES = 30

async function buildClaimContext(
  pool: Pool,
  invocation: { workspaceId: string; activeStreamId: string; sourceMessageId: string; actorId: string },
  verdict: DeliveryVerdict
): Promise<ExternalContextHandle | undefined> {
  if (verdict.delivery !== "plaintext") return undefined
  const stream = await StreamRepository.findById(pool, invocation.workspaceId, invocation.activeStreamId)
  if (!stream) return undefined

  const { opening, messages: surrounding } = await MessageWindows.around(
    pool,
    stream,
    invocation.sourceMessageId,
    CLAIM_CONTEXT_MAX_MESSAGES,
    0
  )
  const messageOpening = opening && isMessageId(opening.id) ? [opening] : []
  const prior = [...messageOpening, ...surrounding.filter((m) => m.id !== invocation.sourceMessageId)]
  const authorNames = await resolveAuthorDisplayNames(pool, invocation.workspaceId, prior)
  return {
    kind: "inline",
    messages: prior.map((m) => {
      const authorDisplayName = authorNames.get(m.authorId)
      return {
        messageId: m.id,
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
  const [wraps, trigger, activeStream] = await Promise.all([
    StreamE2eKeyWrapsRepository.listForStream(pool, invocation.workspaceId, invocation.rootStreamId),
    MessageRepository.findById(pool, invocation.workspaceId, invocation.sourceMessageId),
    StreamRepository.findById(pool, invocation.workspaceId, invocation.activeStreamId),
  ])
  if (!trigger || trigger.deletedAt || !activeStream) {
    throw new HttpError("Sealed claim trigger message is gone", { status: 409, code: "TRIGGER_MESSAGE_GONE" })
  }
  const { opening, messages: surrounding } = await MessageWindows.around(
    pool,
    activeStream,
    invocation.sourceMessageId,
    CLAIM_CONTEXT_MAX_MESSAGES,
    0
  )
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
    threadOpening: opening,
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
  botRuntimeWriteOps?: BotRuntimeWriteOps
  getAccessibleStreamIds?: (req: Request) => Promise<string[]>
  streamService: StreamService
  eventService: EventService
  conversationService?: ConversationService
  labelService: LabelService
  labelAssignmentService: LabelAssignmentService
  accessLogService?: AccessLogService
  userE2eKeysService?: UserE2eKeysService
  pool: Pool
  io: Server
}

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
    const user = actingUser(req)
    if (user) {
      return resolveUserAccessibleStreamIds(pool, req.workspaceId!, user.id, {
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
  accessLogService: providedAccessLogService,
  userE2eKeysService: providedUserE2eKeysService,
  pool,
  io,
}: PublicApiDeps) {
  const accessLogService = providedAccessLogService ?? new AccessLogService({ pool })
  const botRuntimeWriteOps =
    providedWriteOps ?? createBotRuntimeWriteOps({ pool, io, botRuntimeService, botChannelService })
  const conversationService = providedConversationService ?? new ConversationService(pool)
  const userE2eKeysService = providedUserE2eKeysService ?? new UserE2eKeysService(pool)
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
    const user = actingUser(req)
    return user
      ? { kind: "users", userIds: [user.id] }
      : { kind: "streams", streamIds: accessibleStreamIds, browses: !req.sandboxSession }
  }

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

  async function canReadStream(req: Request, streamId: string): Promise<boolean> {
    if (req.sandboxSession) return isSandboxStreamReadable(pool, req.sandboxSession, streamId)
    const user = actingUser(req)
    if (user) return (await streamService.tryAccess(streamId, req.workspaceId!, user.id)) !== null
    if (req.botApiKey) {
      return botChannelService.isStreamAccessibleForBot(req.workspaceId!, req.botApiKey.botId, streamId)
    }
    throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
  }

  async function assertStreamAccessible(req: Request, streamId: string): Promise<void> {
    if (!(await canReadStream(req, streamId))) {
      throw new HttpError("Stream not accessible", { status: 403, code: "FORBIDDEN" })
    }
  }

  async function isEffectivelyArchived(stream: Stream): Promise<boolean> {
    if (stream.archivedAt != null) return true
    return StreamRepository.isEffectivelyArchived(pool, stream.workspaceId, stream.id)
  }

  async function archivedStreamIdsOnPage(
    workspaceId: string,
    streamIds: string[],
    showArchived: boolean
  ): Promise<Set<string>> {
    if (!showArchived) return new Set()
    return new Set(await StreamRepository.filterEffectivelyArchivedIds(pool, workspaceId, streamIds))
  }

  async function displayNameContext(stream: Stream): Promise<DisplayNameContext | undefined> {
    if (stream.type !== StreamTypes.THREAD || stream.displayName !== null || !stream.parentStreamId) return undefined
    const parent = await StreamRepository.findById(pool, stream.workspaceId, stream.parentStreamId)
    return parent ? { parentStream: parent } : undefined
  }

  function setStreamArchived(archived: boolean) {
    return async function archiveHandler(req: Request, res: Response) {
      const streamId = req.params.streamId
      await assertStreamAccessible(req, streamId)
      const stream = await streamService.setStreamArchived(req.workspaceId!, streamId, apiKeyPrincipal(req), archived)
      if (!stream) throw new HttpError("Stream not found", { status: 404, code: "NOT_FOUND" })
      res.json({ data: serializeStream(stream, await isEffectivelyArchived(stream), await displayNameContext(stream)) })
    }
  }

  async function assertNotE2eStream(workspaceId: string, streamId: string): Promise<void> {
    if (await E2eStreamsRepository.isE2eStream(pool, workspaceId, streamId)) {
      throw new HttpError("Stream is end-to-end encrypted; the public API cannot post plaintext to it", {
        status: 400,
        code: "E2E_STREAM_PLAINTEXT_UNSUPPORTED",
      })
    }
  }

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

  async function resolveMessageMutation(messageId: string, req: Request) {
    const message = await eventService.getMessageById(req.workspaceId!, messageId)
    const user = actingUser(req)
    if (user) {
      return { message, actorId: user.id, actorType: AuthorTypes.USER as AuthorType, displayName: user.name }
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

  async function resolveAccessibleConversation(req: Request, conversationId: string): Promise<Conversation> {
    const conversation = await ConversationRepository.findById(pool, req.workspaceId!, conversationId)
    if (!conversation) {
      throw new HttpError("Conversation not found", { status: 404, code: "NOT_FOUND" })
    }
    await assertStreamAccessible(req, conversation.streamId)
    return conversation
  }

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

  function largeUploader(req: Request): string {
    const user = actingUser(req)
    if (user) return user.id
    if (req.botApiKey) return req.botApiKey.botId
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
      const uploadedBy = largeUploader(req)
      const maxSizeBytes = maxReservableSizeBytes({ e2e: false })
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
        uploadedBy,
        filename: body.filename,
        mimeType: body.mimeType,
        sizeBytes: body.sizeBytes,
        e2e: false,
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
        uploadedBy: largeUploader(req),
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
        uploadedBy: largeUploader(req),
      })
      sendCompletedLargeUpload(res, result)
    },

    async uploadAttachment(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const uploadedBy = req.sandboxSession?.personaId ?? actingUser(req)?.id ?? req.botApiKey?.botId
      if (!uploadedBy) throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })

      const file = req.file
      if (!file || !file.key) {
        return res.status(400).json({ error: "No file provided" })
      }
      const attachmentId = req.attachmentId
      if (!attachmentId) {
        throw new HttpError("Attachment id was not generated", { status: 500, code: "INTERNAL_ERROR" })
      }

      const e2e = validateRequest(e2eUploadFlagSchema, req.body)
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
            e2eEnabled: await E2eStreamsRepository.isE2eStream(pool, req.workspaceId!, link.rootStreamId),
          },
        })
      }
      const resumeAfterIdentityConflict = async (error: unknown) => {
        if (!isUniqueViolation(error)) throw error
        const revived = await botRuntimeService.findActivePiRemoteSession(identity)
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

      const reattachParams = {
        workspaceId: req.workspaceId!,
        botId: bot.id,
        runtimeKind: data.runtimeKind,
        instanceId: data.instanceId,
        runtimeSessionId: data.runtimeSessionId,
      }
      let reattach = await botRuntimeService.reattachArchivedRuntimeSession(reattachParams)
      if (reattach.status === "archived_stream" && data.ifArchived === "replace") {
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
      for (const wrap of data.wraps) {
        if (wrap.recipientKind === "user" && wrap.recipientKeyId !== e2e.ownerUserKeyId) {
          throw new HttpError("A user wrap must target the stream owner's key", {
            status: 400,
            code: "E2E_OWNER_KEY_MISMATCH",
          })
        }
      }
      await withTransaction(pool, async (client) => {
        await client.query(`SELECT 1 FROM e2e_streams WHERE workspace_id = $1 AND stream_id = $2 FOR UPDATE`, [
          workspaceId,
          streamId,
        ])
        const existing = await StreamE2eKeyWrapsRepository.listForStream(client, workspaceId, streamId)
        if (existing.some((wrap) => wrap.keyGeneration === data.keyGeneration)) {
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

    async listStartableBotRuntimeSessions(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const query = validateRequest(listStartableRuntimeSessionsSchema, req.query)
      const startable = await botRuntimeService.listStartableSessions({
        workspaceId: req.workspaceId!,
        botId: req.botApiKey.botId,
        starterInstanceId: query.starterInstanceId,
      })
      res.json({
        data: startable.map(({ link, rootDisplayName, model }) => ({
          rootStreamId: link.rootStreamId,
          instanceId: link.instanceId,
          runtimeSessionId: link.runtimeSessionId,
          runtimeKind: link.runtimeKind,
          displayName: rootDisplayName,
          model,
        })),
      })
    },

    async failBotRuntimeSessionStart(req: Request, res: Response) {
      if (!req.botApiKey) throw new HttpError("Bot API key required", { status: 403, code: "FORBIDDEN" })
      const data = validateRequest(failRuntimeSessionStartSchema, req.body)
      const workspaceId = req.workspaceId!
      const botId = req.botApiKey.botId
      const {
        link: ended,
        botName,
        rootOwnerId,
      } = await botRuntimeService.endUnstartedSession({
        workspaceId,
        botId,
        instanceId: data.instanceId,
        runtimeSessionId: data.runtimeSessionId,
      })
      await postBotRuntimeNotice(
        { db: pool, eventService },
        {
          workspaceId,
          botId,
          streamId: ended.rootStreamId,
          recipientUserId: rootOwnerId,
          contentMarkdown: `**${botName} could not start a session for this scratchpad.**\n\n${data.message}`,
          clientMessageId: `bot-runtime-start-failed:${ended.rootStreamId}:${data.runtimeSessionId}`,
          notice: "session_start_failed",
          detail: data.message,
        }
      )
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
        sealedAck = await buildSessionControlSealedAck(pool, invocation, data.instanceId)
      }

      let claimValidForSession = true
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
        await resolveLockedStreamAuthorities(tx, {
          workspaceId,
          streamIds: [snapshot.responseStreamId],
          principal: { kind: "bot", botId },
        })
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

    async startBotInvocationSealedStep(req: Request, res: Response) {
      const data = validateRequest(startSealedInvocationStepSchema, req.body)
      const { session, stream, bot, callbackToken } = await authorizeSealedInvocationCallback(req)
      assertReplyKeyGeneration(session, data.envelope)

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
      if (sessionFinalized) {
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
          if (contentMarkdown) await assertNotE2eStream(req.workspaceId!, claim.responseStreamId)
          let message: Message | null = null
          if (data.sealedReply) {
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
      if (sessionFinalized) {
        try {
          for (const step of synthesizedSteps) {
            io.to(`ws:${req.workspaceId!}:agent_session:${completed.id}`).emit("agent_session:step:completed", {
              sessionId: completed.id,
              step: serializeTraceStep(step),
            })
          }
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
      const failed = await withTransaction(pool, async (client) => {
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
        if (session?.status === AgentSessionStatuses.RUNNING) {
          const stream = await StreamRepository.findById(client, session.workspaceId, session.streamId)
          await failSessionWithLifecycleInTransaction(client, session, stream, data.errorMessage)
        }
        return failed
      })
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

      const { query, exact, streams, memoType, knowledgeType, tags, scope, before, after, ownerUserId, limit } =
        validateRequest(searchMemosSchema, req.body)
      const normalized = normalizeMemoSearchMode(query, exact)
      const accessibleStreamIds = await getAccessibleStreamIds(req)

      if (accessibleStreamIds.length === 0) {
        return res.json({ data: [] })
      }

      let memoFilterStreamIds: string[] | undefined
      if (streams && streams.length > 0) {
        memoFilterStreamIds = await SearchRepository.expandStreamIdsWithThreads(pool, workspaceId, streams)
        if (memoFilterStreamIds.length === 0) {
          return res.json({ data: [] })
        }
      }

      const results = await memoExplorerService.search({
        workspaceId,
        permissions: {
          accessibleStreamIds,
          userId: actingUser(req)?.id,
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
          ownerUserId,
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
      const userId = actingUser(req)?.id

      const recalled = await preparedRecall.recall({
        workspaceId,
        invokingUserId: userId,
        surface: "public_api",
        query,
        accessibleStreamIds: new Set(accessibleStreamIds),
        memoViewerUserId: userId,
        memoAudience: memoAudienceForRequest(req, accessibleStreamIds),
        asker: undefined,
        conversation: undefined,
      })

      setAuditSubjects(
        res,
        recalled.memos.map((memo) => ({ type: "memo", id: memo.id }))
      )
      res.json(serializeMemoRecall(recalled))
    },

    async getMemo(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const memoId = req.params.memoId
      const accessibleStreamIds = await getAccessibleStreamIds(req)

      const memo = await memoExplorerService.getById(workspaceId, memoId, {
        accessibleStreamIds,
        userId: actingUser(req)?.id,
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

      res.on("close", () => object.stream.destroy())
      object.stream.on("error", (err) => {
        if (!res.headersSent) {
          res.removeHeader("Content-Length")
          res.removeHeader("Content-Disposition")
          res.status(500).end()
        } else {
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

      let actorId: string
      let actorType: AuthorType
      const user = actingUser(req)
      if (user) {
        actorId = user.id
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

      res.json({ data: serializeStream(updated, false, await displayNameContext(updated)) })
    },

    archiveStream: setStreamArchived(true),
    unarchiveStream: setStreamArchived(false),

    async createStream(req: Request, res: Response) {
      const body = validateRequest(createStreamSchema, req.body)
      const user = requireStreamMembershipUser(req)
      const workspaceId = req.workspaceId!
      const stream =
        body.type === "dm"
          ? await streamService.findOrCreateDm({ workspaceId, userOneId: user.id, userTwoId: body.userId })
          : await streamService.create({
              workspaceId,
              type: StreamTypes.CHANNEL,
              slug: body.slug,
              description: body.description,
              visibility: body.visibility,
              memberIds: body.memberIds,
              createdBy: user.id,
            })
      res.status(201).json({ data: serializeStream(stream, false) })
    },

    async joinStream(req: Request, res: Response) {
      const user = requireStreamMembershipUser(req)
      const workspaceId = req.workspaceId!
      const streamId = req.params.streamId
      if (!(await streamService.tryAccess(streamId, workspaceId, user.id))) throw new StreamNotFoundError()
      await streamService.joinPublicChannel(streamId, workspaceId, user.id)
      const stream = await streamService.validateStreamAccess(streamId, workspaceId, user.id)
      res.json({ data: serializeStream(stream, await isEffectivelyArchived(stream), await displayNameContext(stream)) })
    },

    async addStreamMember(req: Request, res: Response) {
      const { userId } = validateRequest(addStreamMemberSchema, req.body)
      const actor = requireStreamMembershipUser(req)
      const workspaceId = req.workspaceId!
      const streamId = req.params.streamId
      const stream = await streamService.validateStreamAccess(streamId, workspaceId, actor.id)
      if (!streamCapabilities(stream).addMembers) {
        throw new HttpError("Cannot add members to this stream type", { status: 400, code: "ADD_MEMBER_NOT_ALLOWED" })
      }
      await streamService.addMember(streamId, userId, workspaceId, actor.id)
      res.status(204).end()
    },

    async removeStreamMember(req: Request, res: Response) {
      const { userId } = validateRequest(userIdParamSchema, req.params)
      const actor = requireStreamMembershipUser(req)
      const workspaceId = req.workspaceId!
      const streamId = req.params.streamId
      await streamService.validateStreamAccess(streamId, workspaceId, actor.id)
      await streamService.removeMember(streamId, userId, workspaceId, actor.id)
      res.status(204).end()
    },

    async listStreamE2eKeyWraps(req: Request, res: Response) {
      const streamId = req.params.streamId
      await assertStreamAccessible(req, streamId)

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
      const user = actingUser(req)
      if (user) {
        rows = await ConversationBoardRepository.findByWorkspaceForViewer(pool, workspaceId, user.id, {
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

    async getStreamConversationMap(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const streamId = req.params.streamId
      const { tz } = validateRequest(getStreamConversationMapSchema, req.query, invalidTimezone)
      await assertStreamAccessible(req, streamId)
      const stream = await streamService.getStreamById(workspaceId, streamId)
      if (!stream) throw new HttpError("Stream not found", { status: 404, code: "NOT_FOUND" })

      const map = await conversationService.getStreamMap(workspaceId, streamId, tz)
      const threadIds =
        stream.type === StreamTypes.DOC
          ? [...new Set(map.conversations.map((c) => c.streamId))].filter((id) => id !== stream.id)
          : []
      const readable = await Promise.all(threadIds.map((id) => canReadStream(req, id)))
      const unreadableThreadIds = new Set(threadIds.filter((_, index) => !readable[index]))
      const conversations = map.conversations.filter((c) => !unreadableThreadIds.has(c.streamId))
      const shownIds = new Set(conversations.map((c) => c.id))
      res.json({
        data: {
          conversations: conversations.map((conversation) => ({
            ...conversation,
            topicSummary: publicTopicSummary(
              conversation.topicSummary,
              conversation.streamId === stream.id ? stream : undefined
            ),
          })),
          days: map.days.filter((day) => shownIds.has(day.conversationId)),
        },
      })
    },

    async getConversation(req: Request, res: Response) {
      const conversation = await resolveAccessibleConversation(req, req.params.conversationId)
      const streamsById = await resolveConversationStreams(pool, req.workspaceId!, [conversation])
      const stream = streamsById.get(conversation.streamId)
      const archived = stream !== undefined && (await isEffectivelyArchived(stream))
      res.json({ data: serializeConversation(conversation, stream, archived) })
    },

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

    async sendMessage(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const streamId = req.params.streamId

      const { content, sealed, clientMessageId, metadata, conversation } = validateRequest(sendMessageSchema, req.body)

      await eventService.assertStreamWritableForPrincipal(apiKeyPrincipal(req), workspaceId, streamId)
      await assertE2eMatchesStream(workspaceId, streamId, sealed != null)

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
      const user = actingUser(req)
      if (!user) {
        throw new HttpError("Most-used emoji are a person's own; a bot key has none", {
          status: 403,
          code: "USER_KEY_REQUIRED",
        })
      }
      const { type, query, limit } = validateRequest(listMyMostUsedEmojisSchema, req.query)

      const [weights, entries] = await Promise.all([
        EmojiUsageRepository.getWeights(pool, req.workspaceId!, user.id),
        findEmoji(req.workspaceId!, type, query),
      ])
      const weightOf = (entry: EmojiEntry) => entry.aliases.reduce((sum, alias) => sum + (weights[alias] ?? 0), 0)
      const ranked = entries
        .filter((entry) => weightOf(entry) > 0)
        .sort((a, b) => weightOf(b) - weightOf(a) || byShortcode(a, b))

      res.json({ data: ranked.slice(0, limit).map(serializeEmoji) })
    },

    async getMe(req: Request, res: Response) {
      const workspaceId = req.workspaceId!

      const apiVersion = {
        pinned: req.userApiKey ? req.userApiKey.apiVersion : (req.botApiKey?.apiVersion ?? null),
        resolved: req.apiVersion ?? CURRENT_API_VERSION,
        current: CURRENT_API_VERSION,
        supported: [...API_VERSIONS],
      }

      const user = actingUser(req)
      if (user) {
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

    async listMyBots(req: Request, res: Response) {
      if (req.botApiKey) {
        throw new HttpError("Bot keys cannot list personal bots", { status: 403, code: "FORBIDDEN" })
      }
      const user = actingUser(req)
      if (!user) {
        throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
      }

      const workspaceId = req.workspaceId!
      const userId = user.id

      const query = validateRequest(listMyBotsSchema, req.query)
      const traits = query.traits ? [query.traits] : []

      const bots = await BotRepository.listByOwner(pool, workspaceId, userId, { traits })
      res.json({ data: bots.map(serializeBot) })
    },

    async getMyE2eKey(req: Request, res: Response) {
      if (req.botApiKey) {
        throw new HttpError("Bot keys have no user encryption key", { status: 403, code: "FORBIDDEN" })
      }
      const user = actingUser(req)
      if (!user) {
        throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
      }
      const ring = await userE2eKeysService.getActive(req.workspaceId!, user.id)
      if (!ring) {
        throw new HttpError("E2E key not set up", { status: 404, code: "E2E_KEY_NOT_FOUND" })
      }
      const { key, slots } = ring
      const passphrase = slots.find((slot) => slot.kind === "passphrase")
      if (!passphrase?.kdfSalt || !passphrase.kdfParams) {
        throw new HttpError("The E2E key has no passphrase to unlock it with", {
          status: 404,
          code: "E2E_PASSPHRASE_NOT_SET",
        })
      }
      res.json({
        data: {
          keyId: key.keyId,
          publicKey: key.publicKey.toString("base64"),
          encryptedPrivateBundle: passphrase.wrappedPrivate.toString("base64"),
          kdfSalt: passphrase.kdfSalt.toString("base64"),
          kdfParams: passphrase.kdfParams,
          createdAt: key.createdAt.toISOString(),
        },
      })
    },

    async listAuditEvents(req: Request, res: Response) {
      const { actorId, onBehalfOfUserId, operation, from, to, after, limit } = validateRequest(
        listAuditEventsSchema,
        req.query
      )
      const principal = apiKeyPrincipal(req)
      const callerId = principal.kind === "user" ? principal.userId : principal.botId
      const isAdmin = principalHasPermission(req, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)
      const rows = await accessLogService.listWorkspacePage({
        workspaceId: req.workspaceId!,
        visibleToId: isAdmin ? undefined : callerId,
        actorId,
        onBehalfOfUserId,
        operation,
        from: from ? new Date(from) : undefined,
        to: to ? new Date(to) : undefined,
        cursor: decodeKeysetCursor(after),
        limit: limit + 1,
      })

      const hasMore = rows.length > limit
      const page = hasMore ? rows.slice(0, limit) : rows
      const last = page[page.length - 1]
      res.json({
        data: page.map((row) => {
          const ownRow = row.actorId === callerId
          return {
            id: row.id,
            occurredAt: row.occurredAt.toISOString(),
            actor: { type: row.actorType, id: row.actorId },
            onBehalfOfUserId: row.onBehalfOfUserId,
            authRef: row.authRef,
            operation: row.operation,
            accessKind: row.accessKind,
            outcome: row.outcome,
            subjects: row.subjects,
            detail: row.detail,
            ip: ownRow ? row.ip : null,
            userAgent: ownRow ? row.userAgent : null,
          }
        }),
        hasMore,
        cursor: last ? encodeKeysetCursor({ at: last.cursorKey, id: last.id }) : null,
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
