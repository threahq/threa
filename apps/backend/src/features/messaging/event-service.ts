import type { Pool, PoolClient } from "pg"
import { withTransaction, withClient } from "../../db"
import { StreamEventRepository, type StreamEvent, type MoveEventIdSequenceUpdate } from "../streams"
import {
  StreamRepository,
  publishThreadUpdated,
  adjustStreamMessageCount,
  lockMessageCountStreams,
  type Stream,
  type ThreadUpdatedSource,
} from "../streams"
import {
  StreamMemberRepository,
  SparseReadRepository,
  ReadStateRepository,
  resolveInboxClearMode,
  releaseInboxHold,
} from "../streams"
import {
  assertStreamWritable,
  assertStreamsWritable,
  resolveLockedStreamAuthorities,
  checkStreamAccess,
  resolveEffectiveAccessStream,
  type StreamWritePrincipal,
} from "../streams"
import { MessageRepository, type Message, type MoveMessageSequenceUpdate } from "./repository"
import { collectSharedMessageRefs, hydrateSharedMessageRefsForRoom, toDualSlotMaps, ShareService } from "./sharing"
import { resolveMessageReferences } from "./references"
import {
  AttachmentRepository,
  AttachmentReferenceRepository,
  AttachmentUploadRepository,
  isAttachmentReadableViaShareOrReference,
  isAttachmentSafeForSharing,
  toAttachmentSummary,
  type Attachment,
  type AttachmentUpload,
} from "../attachments"
import { OutboxRepository } from "../../lib/outbox"
import { stableStringify } from "../../lib/stable-stringify"
import { truncateCodePoints } from "../../lib/truncate"
import { AgentSessionRepository, StreamPersonaParticipantRepository } from "../agents"
import { settleMessagesOnEngagement, MemoRepository } from "@threahq/memory"
import { DraftsRepository, toDraftView } from "../drafts"
import { E2eStreamsRepository } from "../e2e-streams"
import { StreamConnectionRepository } from "../stream-connections"
import { StreamContextRepository, contextRowsForMessage, contextSnippet } from "../stream-context"
import { resolveMemoEmbedSummaries, resolveMemoSummariesByStream, threaMemoryQueries } from "../memos"
import {
  attachmentReferenceId,
  blockId,
  eventId,
  messageId,
  messageVersionId,
  streamContextItemId,
  streamId as generateStreamId,
} from "../../lib/id"
import { MessageVersionRepository, type MessageVersion } from "./version-repository"
import { collectAgentBlockAuthorIds, collectMemoEmbedIds, ensureBlockIds } from "@threahq/prosemirror"
import { withDerivedMessageMetadata } from "./metadata-schema"
import { OperationLeaseRepository, serializeBigInt } from "@threahq/backend-common"
import { messagesTotal } from "../../lib/observability"
import { HttpError, MessageNotFoundError, StreamNotFoundError } from "../../lib/errors"
import { resolveMentionContent } from "../mentions"
import { peopleViewerForActor } from "../workspaces"
import { deriveContentMarkdown } from "./content"
import { logger } from "../../lib/logger"
import {
  AttachmentSafetyStatuses,
  AuthorTypes,
  CompanionModes,
  ConversationIntents,
  ProcessingStatuses,
  StreamTypes,
  THREAD_ANCHORABLE_EVENT_TYPES,
  draftStreamScope,
  draftThreadScope,
  type AttachmentSummary,
  type AuthorType,
  type ConversationDirective,
  type MemoEmbedSummary,
  type EventType,
  type SharedMessageRef,
  type SourceItem,
  type JSONContent,
  type ThreadSummary,
  type StreamEvent as WireStreamEvent,
  type MessagesMovedEventPayload,
  type MovedMessagePreview,
  type UnsharedReference,
} from "@threahq/types"

type MessageMutationAuthority =
  | { kind: "internal" }
  | { kind: "principal"; principal: StreamWritePrincipal; presentationOwnerId?: string }

export interface MessageCreatedPayload {
  messageId: string
  contentJson: JSONContent
  contentMarkdown: string
  revision: number
  attachments?: AttachmentSummary[]
  sources?: SourceItem[]
  sessionId?: string
  clientMessageId?: string
  sentVia?: string
  metadata?: Record<string, string>
  declaredConversationId?: string
  threadSummary?: ThreadSummary
  ciphertext?: string
  envelope?: unknown
  e2eVersion?: number
  memoEmbeds?: MemoEmbedSummary[]
}

export interface MessageEditedPayload {
  messageId: string
  contentJson: JSONContent
  contentMarkdown: string
  revision: number
  memoEmbeds: MemoEmbedSummary[]
}

type MessageContentPayload = MessageCreatedPayload | MessageEditedPayload

function isMessageContentEvent(event: StreamEvent): boolean {
  return event.eventType === "message_created" || event.eventType === "message_edited"
}

function withoutDeletedContent(payload: MessageContentPayload, deletedAt: Date) {
  return {
    messageId: payload.messageId,
    contentJson: { type: "doc", content: [{ type: "paragraph" }] } satisfies JSONContent,
    contentMarkdown: "",
    revision: payload.revision,
    ...("clientMessageId" in payload && { clientMessageId: payload.clientMessageId }),
    ...("sessionId" in payload && { sessionId: payload.sessionId }),
    deletedAt: deletedAt.toISOString(),
  }
}

export interface MessageDeletedPayload {
  messageId: string
}

export interface ReactionPayload {
  messageId: string
  emoji: string
  userId: string
}

export interface CreateMessageParams {
  workspaceId: string
  streamId: string
  id?: string
  authorId: string
  authorType: AuthorType
  contentJson: JSONContent
  contentMarkdown: string
  attachmentIds?: string[]
  sources?: SourceItem[]
  sessionId?: string
  clientMessageId?: string
  sentVia?: string
  metadata?: Record<string, string>
  conversation?: ConversationDirective
  confirmedPrivacyWarning?: boolean
  consentedShareSourceIds?: ReadonlySet<string>
  accessibleStreamIds?: string[]
  ciphertext?: Buffer
  envelope?: unknown
  e2eVersion?: number
}

export interface EditMessageParams {
  workspaceId: string
  messageId: string
  streamId: string
  contentJson: JSONContent
  contentMarkdown: string
  actorId: string
  actorType?: AuthorType
  attachmentIds?: string[]
  confirmedPrivacyWarning?: boolean
  accessibleStreamIds?: string[]
}

export interface DeleteMessageParams {
  workspaceId: string
  messageId: string
  streamId: string
  actorId: string
  actorType?: AuthorType
}

export interface AddReactionParams {
  workspaceId: string
  messageId: string
  streamId: string
  emoji: string
  userId: string
  actorType?: AuthorType
}

export interface ReactionResult {
  message: Message
  sequence: bigint | null
}

export interface RemoveReactionParams {
  workspaceId: string
  messageId: string
  streamId: string
  emoji: string
  userId: string
  actorType?: AuthorType
}

export interface MoveMessagesToThreadParams {
  workspaceId: string
  sourceStreamId: string
  targetMessageId: string
  messageIds: string[]
  actorId: string
  leaseKey: string
}

export interface ValidateMoveMessagesToThreadParams {
  workspaceId: string
  sourceStreamId: string
  targetMessageId: string
  messageIds: string[]
  actorId: string
}

export interface MoveMessagesToThreadResult {
  sourceStreamId: string
  destinationStreamId: string
  targetMessageId: string
  movedMessageIds: string[]
  thread: import("../streams").Stream
  events: WireStreamEvent[]
  removedEventIds: string[]
  sourceTombstoneEvent: WireStreamEvent
}

const MOVE_MESSAGES_TO_THREAD_OPERATION = "messages.move_to_thread"

async function assertNotShared(client: PoolClient, workspaceId: string, stream: Stream): Promise<void> {
  const rootStreamId = stream.rootStreamId ?? stream.id
  const shared =
    stream.originWorkspaceId !== null ||
    (await StreamConnectionRepository.listLiveForStream(client, workspaceId, rootStreamId)).length > 0
  if (shared) {
    throw new HttpError("Cannot move messages in a shared channel", { status: 403, code: "STREAM_SHARED" })
  }
}

const MOVED_MESSAGE_PREVIEW_CHAR_CAP = 200

function invalidAttachmentIds(reason: string): HttpError {
  return new HttpError(`Invalid attachment IDs: ${reason}`, { status: 400, code: "INVALID_ATTACHMENT_IDS" })
}

function canonicalMoveLeasePayload(params: {
  sourceStreamId: string
  targetMessageId: string
  messageIds: string[]
}): Record<string, unknown> {
  return {
    sourceStreamId: params.sourceStreamId,
    targetMessageId: params.targetMessageId,
    messageIds: [...params.messageIds].sort(),
  }
}

function payloadsEqual(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  return stableStringify(left) === stableStringify(right)
}

class DuplicateMessageError extends Error {
  constructor(readonly existingMessage: Message) {
    super("Duplicate clientMessageId detected via ON CONFLICT")
  }
}

function assertE2eContentMatch(params: {
  streamIsE2e: boolean
  ciphertext?: Buffer
  envelope?: unknown
  e2eVersion?: number
}): void {
  const hasCiphertext = params.ciphertext !== undefined
  const hasEnvelope = params.envelope !== undefined
  const hasE2eVersion = params.e2eVersion !== undefined
  const hasAnyE2ePayload = hasCiphertext || hasEnvelope || hasE2eVersion

  if (params.streamIsE2e && hasCiphertext && hasEnvelope && hasE2eVersion) return
  if (!params.streamIsE2e && !hasAnyE2ePayload) return

  throw new HttpError(
    params.streamIsE2e
      ? "Stream is end-to-end encrypted; send ciphertext, envelope, and e2eVersion"
      : "Stream is not end-to-end encrypted; send plaintext content",
    {
      status: 400,
      code: params.streamIsE2e ? "E2E_STREAM_REQUIRES_CIPHERTEXT" : "E2E_PAYLOAD_REQUIRES_E2E_STREAM",
    }
  )
}

export interface ConversationAssigner {
  assignInTransaction(
    client: PoolClient,
    params: {
      workspaceId: string
      message: Message
      directive: ConversationDirective
      stream?: Stream | null
      initiatingUserId?: string
    }
  ): Promise<string>

  attachUndeclaredInTransaction(
    client: PoolClient,
    params: {
      workspaceId: string
      message: Message
      stream: Stream | null
      authorType: CreateMessageParams["authorType"]
      now: Date
    }
  ): Promise<string | null>
}

export function isThreadReplyStream(
  stream: { type: string; parentStreamId: string | null; parentAnchorId?: string | null } | null | undefined
): stream is { type: string; parentStreamId: string; parentAnchorId: string } {
  return stream?.type === StreamTypes.THREAD && !!stream.parentStreamId && !!stream.parentAnchorId
}

export class EventService {
  constructor(
    private pool: Pool,
    private conversationAssigner?: ConversationAssigner,
    private now: () => Date = () => new Date()
  ) {}

  private async emitThreadUpdate(
    client: PoolClient,
    threadStream: ThreadUpdatedSource | null,
    options: { includeReplyCount?: boolean } = {}
  ): Promise<void> {
    if (!threadStream) return
    await publishThreadUpdated(client, threadStream, options)
  }

  private async resolveActorType(
    client: PoolClient,
    workspaceId: string,
    streamId: string,
    actorId: string,
    actorType?: AuthorType,
    existingMessage?: Pick<Message, "authorId" | "authorType">
  ): Promise<AuthorType> {
    if (actorType) return actorType

    if (existingMessage && existingMessage.authorId === actorId) {
      return existingMessage.authorType
    }

    const [isMember, isPersona] = await Promise.all([
      // eslint-disable-next-line threa/stream-membership-calls -- membership, not access: a member row is what makes the actor a user author
      StreamMemberRepository.isMember(client, workspaceId, streamId, actorId),
      StreamPersonaParticipantRepository.hasParticipated(client, workspaceId, streamId, actorId),
    ])

    if (isMember && isPersona) {
      throw new Error(`Actor ${actorId} has ambiguous type in stream ${streamId}`)
    }
    if (isMember) return AuthorTypes.USER
    if (isPersona) return AuthorTypes.PERSONA

    throw new Error(`Actor ${actorId} has no resolved type in stream ${streamId}`)
  }

  async createMessage(params: CreateMessageParams): Promise<Message> {
    return (await this.createMessageReturningConversationInternal(params)).message
  }

  async createMessageReturningConversationInternal(
    params: CreateMessageParams,
    onCreated?: (client: PoolClient, message: Message) => Promise<void>
  ): Promise<{ message: Message; conversationId?: string }> {
    return this.createMessageReturningConversationWithAuthority({ kind: "internal" }, params, onCreated)
  }

  async assertStreamWritableForPrincipal(
    principal: StreamWritePrincipal,
    workspaceId: string,
    streamId: string
  ): Promise<void> {
    await withTransaction(this.pool, (client) => assertStreamWritable(client, { workspaceId, streamId, principal }))
  }

  async createMessageForPrincipalReturningConversation(
    principal: StreamWritePrincipal,
    params: CreateMessageParams,
    onCreated?: (client: PoolClient, message: Message) => Promise<void>
  ): Promise<{ message: Message; conversationId?: string }> {
    return this.createMessageReturningConversationWithAuthority({ kind: "principal", principal }, params, onCreated)
  }

  private async createMessageReturningConversationWithAuthority(
    authority: MessageMutationAuthority,
    params: CreateMessageParams,
    onCreated?: (client: PoolClient, message: Message) => Promise<void>
  ): Promise<{ message: Message; conversationId?: string }> {
    try {
      const result = await this._createMessageTxn(authority, params, onCreated)
      return { message: result.message, ...(result.conversationId && { conversationId: result.conversationId }) }
    } catch (error) {
      if (error instanceof DuplicateMessageError) {
        if (authority.kind === "principal") {
          await withTransaction(this.pool, async (client) => {
            await resolveLockedStreamAuthorities(client, {
              workspaceId: params.workspaceId,
              streamIds: [error.existingMessage.streamId],
              principal: authority.principal,
            })
            const principalId =
              authority.principal.kind === "user" ? authority.principal.userId : authority.principal.botId
            const principalType = authority.principal.kind === "user" ? AuthorTypes.USER : AuthorTypes.BOT
            if (error.existingMessage.authorId !== principalId || error.existingMessage.authorType !== principalType) {
              throw new HttpError("Cannot return another actor's message", { status: 403, code: "FORBIDDEN" })
            }
          })
        }
        return { message: error.existingMessage }
      }
      throw error
    }
  }

  async createGeneratedMessage(principal: StreamWritePrincipal, params: CreateMessageParams): Promise<Message> {
    return withTransaction(
      this.pool,
      async (client) => (await this.createMessageForPrincipalInTransaction(client, principal, params)).message
    )
  }

  async createMessageForPrincipalInTransaction(
    client: PoolClient,
    principal: StreamWritePrincipal,
    params: CreateMessageParams
  ): Promise<{ message: Message; conversationId?: string; created: boolean }> {
    if (params.clientMessageId) {
      const existing = await MessageRepository.findByClientMessageId(
        client,
        params.workspaceId,
        params.streamId,
        params.clientMessageId
      )
      if (existing) {
        await resolveLockedStreamAuthorities(client, {
          workspaceId: params.workspaceId,
          streamIds: [existing.streamId],
          principal,
        })
        if (existing.authorId !== params.authorId || existing.authorType !== params.authorType) {
          throw new HttpError("Cannot return another actor's message", { status: 403, code: "FORBIDDEN" })
        }
        return { message: existing, created: false }
      }
    }
    await assertStreamWritable(client, {
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      principal,
    })
    return this.createMessageInTransaction(client, params, principal.kind === "user" ? principal.userId : undefined)
  }

  async createMessageInTransaction(
    client: PoolClient,
    params: CreateMessageParams,
    initiatingUserId?: string
  ): Promise<{ message: Message; conversationId?: string; created: boolean }> {
    if (params.clientMessageId) {
      const existing = await MessageRepository.findByClientMessageId(
        client,
        params.workspaceId,
        params.streamId,
        params.clientMessageId
      )
      if (existing) return { message: existing, created: false }
    }
    const msgId = params.id ?? messageId()
    const evtId = eventId()

    const stream = await StreamRepository.findById(client, params.workspaceId, params.streamId)

    assertE2eContentMatch({
      streamIsE2e: stream?.e2eEnabled === true,
      ciphertext: params.ciphertext,
      envelope: params.envelope,
      e2eVersion: params.e2eVersion,
    })

    const resolvedCreate = await resolveMentionContent(
      client,
      params.workspaceId,
      params.contentJson,
      peopleViewerForActor(params.authorType, params.authorId)
    )
    if (resolvedCreate.changed) {
      params.contentJson = resolvedCreate.contentJson
      params.contentMarkdown = deriveContentMarkdown(resolvedCreate.contentJson)
    }

    if (stream?.e2eEnabled !== true) {
      const resolvedReferences = await resolveMessageReferences(client, {
        workspaceId: params.workspaceId,
        contentJson: params.contentJson,
        targetStreamId: params.streamId,
        canReadSourceStream: this.sourceStreamReader(
          client,
          params.workspaceId,
          params.authorId,
          params.accessibleStreamIds
        ),
        sendUnreadableReferencesPrivate: params.consentedShareSourceIds !== undefined,
      })
      if (resolvedReferences.changed) {
        params.contentJson = resolvedReferences.contentJson
        params.contentMarkdown = deriveContentMarkdown(resolvedReferences.contentJson)
      }
      params.contentJson = ensureBlockIds(params.contentJson, blockId)
    }

    let attachmentSummaries: AttachmentSummary[] | undefined
    const attachmentsToAttach: string[] = []
    const attachmentsToReference: string[] = []
    if (params.attachmentIds && params.attachmentIds.length > 0) {
      const attachments = await AttachmentRepository.findByIds(client, params.workspaceId, params.attachmentIds)
      if (attachments.length !== params.attachmentIds.length) {
        throw invalidAttachmentIds("not all attachments were found")
      }
      for (const a of attachments) {
        const isFreshUpload = a.messageId === null && (a.streamId === null || a.streamId === params.streamId)
        if (!isAttachmentSafeForSharing(a.safetyStatus)) {
          const isPendingReservation =
            (a.safetyStatus === AttachmentSafetyStatuses.PENDING_UPLOAD ||
              a.safetyStatus === AttachmentSafetyStatuses.PENDING_SCAN) &&
            isFreshUpload &&
            a.uploadedBy === params.authorId
          if (!isPendingReservation) {
            throw invalidAttachmentIds("must be malware-scan clean, E2E-encrypted, or this author's own pending upload")
          }
        }
        if ((a.e2eOnly === true) !== (params.ciphertext !== undefined)) {
          throw invalidAttachmentIds(
            a.e2eOnly
              ? "an E2E attachment can only be bound to a sealed message"
              : "a sealed message can only bind E2E attachments"
          )
        }
        if (isFreshUpload) {
          attachmentsToAttach.push(a.id)
          continue
        }
        let accessible = false
        if (params.accessibleStreamIds) {
          const accessibleSet = new Set(params.accessibleStreamIds)
          if (a.streamId && accessibleSet.has(a.streamId)) {
            accessible = true
          } else {
            const refStreamIds = await AttachmentReferenceRepository.findReferencingStreamIds(
              client,
              params.workspaceId,
              a.id
            )
            accessible = refStreamIds.some((streamId) => accessibleSet.has(streamId))
          }
        } else {
          if (a.streamId) {
            accessible = (await checkStreamAccess(client, a.streamId, params.workspaceId, params.authorId)) !== null
          }
          if (!accessible) {
            accessible = await isAttachmentReadableViaShareOrReference(client, a, params.workspaceId, params.authorId)
          }
        }
        if (!accessible) {
          throw invalidAttachmentIds("cannot reference an attachment without read access")
        }
        attachmentsToReference.push(a.id)
      }

      if (attachmentsToAttach.length > 0) {
        const attached = await AttachmentRepository.attachToMessage(
          client,
          params.workspaceId,
          attachmentsToAttach,
          msgId,
          params.streamId
        )
        if (attached !== attachmentsToAttach.length) {
          if (params.clientMessageId) {
            const winner = await MessageRepository.findByClientMessageId(
              client,
              params.workspaceId,
              params.streamId,
              params.clientMessageId
            )
            if (winner) throw new DuplicateMessageError(winner)
          }
          throw new Error("Failed to attach all files")
        }
      }

      let summaryRows = attachments
      const unsettledIds = attachments
        .filter(
          (a) =>
            !isAttachmentSafeForSharing(a.safetyStatus) ||
            a.processingStatus === ProcessingStatuses.PENDING ||
            a.processingStatus === ProcessingStatuses.PROCESSING
        )
        .map((a) => a.id)
      let uploadsByAttachmentId = new Map<string, AttachmentUpload>()
      if (unsettledIds.length > 0) {
        const refreshed = await AttachmentRepository.findByIds(client, params.workspaceId, unsettledIds)
        const refreshedById = new Map(refreshed.map((a) => [a.id, a]))
        summaryRows = attachments.map((a) => refreshedById.get(a.id) ?? a)
        const stillPendingIds = summaryRows.filter((a) => !isAttachmentSafeForSharing(a.safetyStatus)).map((a) => a.id)
        uploadsByAttachmentId = await AttachmentUploadRepository.findByAttachmentIds(
          client,
          params.workspaceId,
          stillPendingIds
        )
      }
      attachmentSummaries = summaryRows.map((a) => toAttachmentSummary(a, uploadsByAttachmentId.get(a.id)?.status))
    }

    const metadata = withDerivedMessageMetadata(params.metadata, collectAgentBlockAuthorIds(params.contentJson))

    const declaredConversationId =
      params.conversation?.intent === ConversationIntents.EXISTING ? params.conversation.conversationId : undefined

    const memoEmbeds = await resolveMemoEmbedSummaries(
      client,
      params.workspaceId,
      params.contentJson,
      stream?.rootStreamId ?? params.streamId
    )

    await adjustStreamMessageCount(client, params.workspaceId, params.streamId, 1)

    const event = await StreamEventRepository.insert(client, {
      id: evtId,
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      eventType: "message_created",
      payload: {
        messageId: msgId,
        contentJson: params.contentJson,
        contentMarkdown: params.contentMarkdown,
        revision: 1,
        ...(attachmentSummaries && { attachments: attachmentSummaries }),
        ...(params.sources && params.sources.length > 0 && { sources: params.sources }),
        ...(params.sessionId && { sessionId: params.sessionId }),
        ...(params.clientMessageId && { clientMessageId: params.clientMessageId }),
        ...(params.sentVia && { sentVia: params.sentVia }),
        ...(declaredConversationId && { declaredConversationId }),
        ...(memoEmbeds.length > 0 && { memoEmbeds }),
        ...(metadata && { metadata }),
        ...(params.ciphertext && { ciphertext: params.ciphertext.toString("base64") }),
        ...(params.envelope !== undefined && { envelope: params.envelope }),
        ...(params.e2eVersion !== undefined && { e2eVersion: params.e2eVersion }),
      } satisfies MessageCreatedPayload,
      actorId: params.authorId,
      actorType: params.authorType,
      createdAt: this.now(),
    })

    const message = await MessageRepository.insert(client, {
      id: msgId,
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      sequence: event.sequence,
      authorId: params.authorId,
      authorType: params.authorType,
      contentJson: params.contentJson,
      contentMarkdown: params.contentMarkdown,
      clientMessageId: params.clientMessageId,
      sentVia: params.sentVia,
      metadata,
      conversationIntent: params.conversation?.intent,
      ciphertext: params.ciphertext,
      envelope: params.envelope,
      e2eVersion: params.e2eVersion,
    })

    if (message.id !== msgId) {
      throw new DuplicateMessageError(message)
    }

    messagesTotal.inc({
      workspace_id: params.workspaceId,
      stream_type: stream?.type || "unknown",
      author_type: params.authorType,
    })

    if (params.authorType === "user") {
      const inboxClearMode = await resolveInboxClearMode(client, params.workspaceId, params.authorId)
      if (inboxClearMode === "interaction") {
        await ReadStateRepository.advance(client, params.workspaceId, params.streamId, params.authorId, evtId, {
          holdInInbox: false,
        })
        await releaseInboxHold(client, params.workspaceId, params.authorId, [params.streamId])
      } else {
        const { held } = await ReadStateRepository.advance(
          client,
          params.workspaceId,
          params.streamId,
          params.authorId,
          evtId,
          {
            holdInInbox: inboxClearMode === "manual",
          }
        )
        if (held) {
          await OutboxRepository.insert(client, "stream:inbox_updated", {
            workspaceId: params.workspaceId,
            authorId: params.authorId,
            streamIds: [params.streamId],
            held: true,
          })
        }
      }
    }

    if (params.authorType === "persona") {
      await StreamPersonaParticipantRepository.recordParticipation(
        client,
        params.workspaceId,
        params.streamId,
        params.authorId
      )
    }

    const attachmentReferenceIds = [...attachmentsToAttach, ...attachmentsToReference]
    if (attachmentReferenceIds.length > 0) {
      await AttachmentReferenceRepository.insertMany(
        client,
        attachmentReferenceIds.map((aid) => ({
          id: attachmentReferenceId(),
          workspaceId: params.workspaceId,
          attachmentId: aid,
          messageId: msgId,
          streamId: params.streamId,
        }))
      )
    }

    if (stream?.e2eEnabled !== true) {
      await StreamContextRepository.insertMany(
        client,
        contextRowsForMessage({
          workspaceId: params.workspaceId,
          streamId: params.streamId,
          rootStreamId: stream?.rootStreamId ?? params.streamId,
          messageId: msgId,
          authorId: params.authorId,
          occurredAt: message.createdAt,
          sequence: event.sequence,
          contentJson: params.contentJson,
          contentMarkdown: params.contentMarkdown,
          attachments: attachmentSummaries ?? [],
        })
      )
    }

    await ShareService.validateAndRecordShares({
      client,
      workspaceId: params.workspaceId,
      targetStreamId: params.streamId,
      shareMessageId: msgId,
      sharerId: params.authorId,
      accessibleStreamIds: params.accessibleStreamIds,
      contentJson: params.contentJson,
      findStream: (db, id) => StreamRepository.findById(db, params.workspaceId, id),
      canReadStream: async (db, workspaceId, streamId, userId) =>
        (await checkStreamAccess(db, streamId, workspaceId, userId)) !== null,
      confirmedPrivacyWarning: params.confirmedPrivacyWarning,
      consentedShareSourceIds: params.consentedShareSourceIds,
    })

    const sharedMessageRefs = new Map<string, SharedMessageRef>()
    collectSharedMessageRefs(params.contentJson, sharedMessageRefs)
    const slotMaps =
      sharedMessageRefs.size > 0
        ? toDualSlotMaps(
            await hydrateSharedMessageRefsForRoom(
              client,
              params.workspaceId,
              params.streamId,
              sharedMessageRefs.values()
            )
          )
        : undefined

    await OutboxRepository.insert(client, "message:created", {
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      event: serializeBigInt(event),
      ...(slotMaps && { slots: slotMaps.slots, sharedMessages: slotMaps.sharedMessages }),
    })

    const messageOrdinal = await StreamEventRepository.countMessagesThrough(
      client,
      params.workspaceId,
      params.streamId,
      event.sequence
    )
    await OutboxRepository.insert(client, "stream:activity", {
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      authorId: params.authorId,
      sequence: event.sequence.toString(),
      messageOrdinal,
      lastMessagePreview: {
        authorId: params.authorId,
        authorType: params.authorType,
        content: params.contentMarkdown,
        createdAt: event.createdAt.toISOString(),
      },
    })

    if (isThreadReplyStream(stream)) {
      const updatedThread = await StreamRepository.bumpThreadReplyCount(client, stream.workspaceId, stream.id, 1)
      await this.emitThreadUpdate(client, updatedThread ?? stream)
    }

    let conversationId: string | undefined
    if (params.conversation) {
      if (!this.conversationAssigner) {
        throw new Error("Message declares a conversation but no ConversationAssigner is configured")
      }
      conversationId = await this.conversationAssigner.assignInTransaction(client, {
        workspaceId: params.workspaceId,
        message,
        directive: params.conversation,
        stream: stream ?? null,
        initiatingUserId,
      })
    } else if (this.conversationAssigner) {
      try {
        conversationId =
          (await withTransaction(client, (tx) =>
            this.conversationAssigner!.attachUndeclaredInTransaction(tx, {
              workspaceId: params.workspaceId,
              message,
              stream: stream ?? null,
              authorType: params.authorType,
              now: this.now(),
            })
          )) ?? undefined
      } catch (err) {
        logger.warn(
          { err, messageId: message.id, streamId: params.streamId },
          "Send-time conversation attach failed; sending without it"
        )
      }
    }

    return { message, conversationId, created: true }
  }

  private async _createMessageTxn(
    authority: MessageMutationAuthority,
    params: CreateMessageParams,
    onCreated?: (client: PoolClient, message: Message) => Promise<void>
  ): Promise<{ message: Message; conversationId?: string; created: boolean }> {
    return withTransaction(this.pool, async (client) => {
      if (params.clientMessageId) {
        const existing = await MessageRepository.findByClientMessageId(
          client,
          params.workspaceId,
          params.streamId,
          params.clientMessageId
        )
        if (existing) {
          if (authority.kind === "principal") {
            await resolveLockedStreamAuthorities(client, {
              workspaceId: params.workspaceId,
              streamIds: [existing.streamId],
              principal: authority.principal,
            })
            const principalId =
              authority.principal.kind === "user" ? authority.principal.userId : authority.principal.botId
            const principalType = authority.principal.kind === "user" ? AuthorTypes.USER : AuthorTypes.BOT
            if (existing.authorId !== principalId || existing.authorType !== principalType) {
              throw new HttpError("Cannot return another actor's message", { status: 403, code: "FORBIDDEN" })
            }
          }
          return { message: existing, created: false }
        }
      }
      if (authority.kind === "principal") {
        await assertStreamWritable(client, {
          workspaceId: params.workspaceId,
          streamId: params.streamId,
          principal: authority.principal,
        })
      }
      const result = await this.createMessageInTransaction(
        client,
        params,
        authority.kind === "principal" && authority.principal.kind === "user" ? authority.principal.userId : undefined
      )
      if (result.created) await onCreated?.(client, result.message)
      return result
    })
  }

  private async withPlacementRecovery<T>(
    workspaceId: string,
    messageId: string,
    candidateStreamId: string,
    operation: (client: PoolClient) => Promise<T>
  ): Promise<T | { kind: "retry"; streamId: string }> {
    try {
      return await withTransaction(this.pool, operation)
    } catch (error) {
      const denial = error as { code?: string }
      if (denial.code !== "STREAM_READ_ONLY" && denial.code !== "STREAM_NOT_FOUND") throw error
      const current = await MessageRepository.findById(this.pool, workspaceId, messageId)
      if (current && current.streamId !== candidateStreamId) return { kind: "retry", streamId: current.streamId }
      throw error
    }
  }

  async editMessageInternal(params: EditMessageParams): Promise<Message | null> {
    return this.editMessageWithAuthority({ kind: "internal" }, params)
  }

  async editMessageForPrincipal(principal: StreamWritePrincipal, params: EditMessageParams): Promise<Message | null> {
    return this.editMessageWithAuthority({ kind: "principal", principal }, params)
  }

  async editGeneratedMessage(principal: StreamWritePrincipal, params: EditMessageParams): Promise<Message | null> {
    return this.editMessageWithAuthority({ kind: "principal", principal, presentationOwnerId: params.actorId }, params)
  }

  private async editMessageWithAuthority(
    authority: MessageMutationAuthority,
    params: EditMessageParams
  ): Promise<Message | null> {
    let streamId =
      authority.kind === "principal"
        ? ((await MessageRepository.findById(this.pool, params.workspaceId, params.messageId))?.streamId ??
          params.streamId)
        : params.streamId
    for (let attempt = 0; attempt < 3; attempt++) {
      params = { ...params, streamId }
      const result = await this.withPlacementRecovery(
        params.workspaceId,
        params.messageId,
        streamId,
        async (client) => {
          if (authority.kind === "principal") {
            await assertStreamWritable(client, {
              workspaceId: params.workspaceId,
              streamId,
              principal: authority.principal,
            })
          }
          if (await E2eStreamsRepository.isE2eStream(client, params.workspaceId, params.streamId)) {
            throw new HttpError("Cannot edit a message in an end-to-end-encrypted stream", {
              status: 400,
              code: "E2E_STREAM_EDIT_UNSUPPORTED",
            })
          }

          const existing = await MessageRepository.findByIdForUpdate(client, params.workspaceId, params.messageId)
          if (!existing || existing.deletedAt) return { kind: "done" as const, value: null }
          if (existing.streamId !== streamId) return { kind: "retry" as const, streamId: existing.streamId }
          if (authority.kind === "principal") {
            const ownerId =
              authority.presentationOwnerId ??
              (authority.principal.kind === "user" ? authority.principal.userId : authority.principal.botId)
            if (existing.authorId !== ownerId) {
              throw new HttpError("Cannot modify another actor's message", { status: 403, code: "FORBIDDEN" })
            }
          }

          if (params.contentMarkdown.trim() === existing.contentMarkdown.trim())
            return { kind: "done" as const, value: existing }

          const actorType = await this.resolveActorType(
            client,
            params.workspaceId,
            params.streamId,
            params.actorId,
            params.actorType,
            existing
          )

          const resolvedEdit = await resolveMentionContent(
            client,
            params.workspaceId,
            params.contentJson,
            peopleViewerForActor(actorType, params.actorId)
          )
          if (resolvedEdit.changed) {
            params.contentJson = resolvedEdit.contentJson
            params.contentMarkdown = deriveContentMarkdown(resolvedEdit.contentJson)
          }

          const resolvedEditReferences = await resolveMessageReferences(client, {
            workspaceId: params.workspaceId,
            contentJson: params.contentJson,
            previousContentJson: existing.contentJson,
            targetStreamId: params.streamId,
            canReadSourceStream: this.sourceStreamReader(
              client,
              params.workspaceId,
              params.actorId,
              params.accessibleStreamIds
            ),
          })
          if (resolvedEditReferences.changed) {
            params.contentJson = resolvedEditReferences.contentJson
            params.contentMarkdown = deriveContentMarkdown(resolvedEditReferences.contentJson)
          }
          params.contentJson = ensureBlockIds(params.contentJson, blockId, existing.contentJson)

          const snapshot = await MessageVersionRepository.insert(client, {
            id: messageVersionId(),
            workspaceId: params.workspaceId,
            messageId: params.messageId,
            versionNumber: existing.revision,
            contentJson: existing.contentJson,
            contentMarkdown: existing.contentMarkdown,
            editedBy: params.actorId,
          })

          const editStream = await StreamRepository.findById(client, params.workspaceId, params.streamId)
          const memoEmbeds = await resolveMemoEmbedSummaries(
            client,
            params.workspaceId,
            params.contentJson,
            editStream?.rootStreamId ?? params.streamId
          )

          const event = await StreamEventRepository.insert(client, {
            id: eventId(),
            workspaceId: params.workspaceId,
            streamId: params.streamId,
            eventType: "message_edited",
            payload: {
              messageId: params.messageId,
              contentJson: params.contentJson,
              contentMarkdown: params.contentMarkdown,
              revision: snapshot.versionNumber + 1,
              memoEmbeds,
            } satisfies MessageEditedPayload,
            actorId: params.actorId,
            actorType,
          })

          const message = await MessageRepository.updateContent(
            client,
            params.workspaceId,
            params.messageId,
            params.contentJson,
            params.contentMarkdown
          )

          if (message) {
            await ShareService.validateAndRecordShares({
              client,
              workspaceId: params.workspaceId,
              targetStreamId: params.streamId,
              shareMessageId: params.messageId,
              sharerId: params.actorId,
              accessibleStreamIds: params.accessibleStreamIds,
              contentJson: params.contentJson,
              findStream: (db, id) => StreamRepository.findById(db, params.workspaceId, id),
              canReadStream: async (db, workspaceId, streamId, userId) =>
                (await checkStreamAccess(db, streamId, workspaceId, userId)) !== null,
              confirmedPrivacyWarning: params.confirmedPrivacyWarning,
            })

            const validatedReferenceIds = await this._validateEditAttachmentReferences(client, params)
            await AttachmentReferenceRepository.deleteByMessageId(client, params.workspaceId, params.messageId)
            if (validatedReferenceIds.length > 0) {
              await AttachmentReferenceRepository.insertMany(
                client,
                validatedReferenceIds.map((aid) => ({
                  id: attachmentReferenceId(),
                  workspaceId: params.workspaceId,
                  attachmentId: aid,
                  messageId: params.messageId,
                  streamId: params.streamId,
                }))
              )
            }

            const sharedMessageRefs = new Map<string, SharedMessageRef>()
            collectSharedMessageRefs(params.contentJson, sharedMessageRefs)
            const slotMaps =
              sharedMessageRefs.size > 0
                ? toDualSlotMaps(
                    await hydrateSharedMessageRefsForRoom(
                      client,
                      params.workspaceId,
                      params.streamId,
                      sharedMessageRefs.values()
                    )
                  )
                : undefined

            await OutboxRepository.insert(client, "message:edited", {
              workspaceId: params.workspaceId,
              streamId: params.streamId,
              event: serializeBigInt(event),
              ...(slotMaps && { slots: slotMaps.slots, sharedMessages: slotMaps.sharedMessages }),
            })

            const stream = await StreamRepository.findById(client, params.workspaceId, params.streamId)

            const contextAttachments =
              validatedReferenceIds.length > 0
                ? await AttachmentRepository.findByIds(client, params.workspaceId, validatedReferenceIds)
                : []
            await StreamContextRepository.replaceForMessage(
              client,
              params.workspaceId,
              params.messageId,
              contextRowsForMessage({
                workspaceId: params.workspaceId,
                streamId: params.streamId,
                rootStreamId: stream?.rootStreamId ?? params.streamId,
                messageId: params.messageId,
                authorId: existing.authorId,
                occurredAt: existing.createdAt,
                sequence: existing.sequence,
                contentJson: params.contentJson,
                contentMarkdown: params.contentMarkdown,
                attachments: contextAttachments,
              })
            )

            if (isThreadReplyStream(stream)) {
              await this.emitThreadUpdate(client, stream, { includeReplyCount: false })
            }
          }

          return { kind: "done" as const, value: message }
        }
      )
      if (result.kind === "done") return result.value
      streamId = result.streamId
    }
    throw new Error(`Message ${params.messageId} placement changed too many times`)
  }

  private sourceStreamReader(
    client: PoolClient,
    workspaceId: string,
    actorId: string,
    accessibleStreamIds?: string[]
  ): (streamId: string) => Promise<boolean> {
    if (accessibleStreamIds) {
      const reach = new Set(accessibleStreamIds)
      return async (streamId) => {
        if (reach.has(streamId)) return true
        const source = await StreamRepository.findById(client, workspaceId, streamId)
        if (!source) return false
        const effective = await resolveEffectiveAccessStream(client, source)
        return reach.has(effective.id)
      }
    }
    return async (streamId) => (await checkStreamAccess(client, streamId, workspaceId, actorId)) !== null
  }

  private async _validateEditAttachmentReferences(client: PoolClient, params: EditMessageParams): Promise<string[]> {
    if (!params.attachmentIds || params.attachmentIds.length === 0) return []

    const attachments = await AttachmentRepository.findByIds(client, params.workspaceId, params.attachmentIds)
    if (attachments.length !== params.attachmentIds.length) {
      throw invalidAttachmentIds("not all attachments were found")
    }

    const validated: string[] = []
    for (const a of attachments) {
      if (a.messageId === params.messageId && a.e2eOnly !== true) {
        validated.push(a.id)
        continue
      }
      if (!isAttachmentSafeForSharing(a.safetyStatus)) {
        throw invalidAttachmentIds("must be malware-scan clean or E2E-encrypted")
      }
      if (a.e2eOnly === true) {
        throw invalidAttachmentIds("an E2E attachment can only be bound to a sealed message")
      }
      if (a.messageId === null && a.streamId === null) {
        throw invalidAttachmentIds("edits cannot attach fresh uploads — reference an existing attachment")
      }

      let accessible = false
      if (params.accessibleStreamIds) {
        const accessibleSet = new Set(params.accessibleStreamIds)
        if (a.streamId && accessibleSet.has(a.streamId)) {
          accessible = true
        } else {
          const refStreamIds = await AttachmentReferenceRepository.findReferencingStreamIds(
            client,
            params.workspaceId,
            a.id
          )
          accessible = refStreamIds.some((streamId) => accessibleSet.has(streamId))
        }
      } else {
        if (a.streamId) {
          accessible = (await checkStreamAccess(client, a.streamId, params.workspaceId, params.actorId)) !== null
        }
        if (!accessible) {
          accessible = await isAttachmentReadableViaShareOrReference(client, a, params.workspaceId, params.actorId)
        }
      }
      if (!accessible) {
        throw invalidAttachmentIds("cannot reference an attachment without read access")
      }
      validated.push(a.id)
    }

    return validated
  }

  async deleteMessageInternal(params: DeleteMessageParams): Promise<Message | null> {
    return this.deleteMessageWithAuthority({ kind: "internal" }, params)
  }

  async deleteMessageForPrincipal(
    principal: StreamWritePrincipal,
    params: DeleteMessageParams
  ): Promise<Message | null> {
    return this.deleteMessageWithAuthority({ kind: "principal", principal }, params)
  }

  async deleteGeneratedMessage(principal: StreamWritePrincipal, params: DeleteMessageParams): Promise<Message | null> {
    return this.deleteMessageWithAuthority(
      { kind: "principal", principal, presentationOwnerId: params.actorId },
      params
    )
  }

  private async deleteMessageWithAuthority(
    authority: MessageMutationAuthority,
    params: DeleteMessageParams
  ): Promise<Message | null> {
    let streamId =
      authority.kind === "principal"
        ? ((await MessageRepository.findById(this.pool, params.workspaceId, params.messageId))?.streamId ??
          params.streamId)
        : params.streamId
    for (let attempt = 0; attempt < 3; attempt++) {
      params = { ...params, streamId }
      const result = await this.withPlacementRecovery(
        params.workspaceId,
        params.messageId,
        streamId,
        async (client) => {
          if (authority.kind === "principal") {
            await assertStreamWritable(client, {
              workspaceId: params.workspaceId,
              streamId,
              principal: authority.principal,
            })
          } else {
            await lockMessageCountStreams(client, params.workspaceId, [streamId])
          }
          const existing = await MessageRepository.findByIdForUpdate(client, params.workspaceId, params.messageId)
          if (!existing || existing.deletedAt) return { kind: "done" as const, value: null }
          if (existing.streamId !== streamId) return { kind: "retry" as const, streamId: existing.streamId }
          if (authority.kind === "principal") {
            const ownerId =
              authority.presentationOwnerId ??
              (authority.principal.kind === "user" ? authority.principal.userId : authority.principal.botId)
            if (existing.authorId !== ownerId) {
              throw new HttpError("Cannot modify another actor's message", { status: 403, code: "FORBIDDEN" })
            }
          }

          const actorType = await this.resolveActorType(
            client,
            params.workspaceId,
            params.streamId,
            params.actorId,
            params.actorType,
            existing
          )

          await adjustStreamMessageCount(client, params.workspaceId, existing.streamId, -1)

          await StreamEventRepository.insert(client, {
            id: eventId(),
            workspaceId: params.workspaceId,
            streamId: params.streamId,
            eventType: "message_deleted",
            payload: {
              messageId: params.messageId,
            } satisfies MessageDeletedPayload,
            actorId: params.actorId,
            actorType,
          })

          const message = await MessageRepository.softDelete(client, params.workspaceId, params.messageId)

          await MessageRepository.markActivityReadForDeleted(client, params.workspaceId, params.messageId)

          await StreamContextRepository.deleteByMessageId(client, params.workspaceId, params.messageId)

          if (message) {
            await OutboxRepository.insert(client, "message:deleted", {
              workspaceId: params.workspaceId,
              streamId: params.streamId,
              messageId: params.messageId,
              deletedAt: message.deletedAt!.toISOString(),
            })

            const stream = await StreamRepository.findById(client, params.workspaceId, params.streamId)
            if (isThreadReplyStream(stream)) {
              const updatedThread = await StreamRepository.bumpThreadReplyCount(
                client,
                stream.workspaceId,
                stream.id,
                -1
              )
              await this.emitThreadUpdate(client, updatedThread ?? stream)
            }
          }

          return { kind: "done" as const, value: message }
        }
      )
      if (result.kind === "done") return result.value
      streamId = result.streamId
    }
    throw new Error(`Message ${params.messageId} placement changed too many times`)
  }

  async moveMessagesToThreadInternal(params: MoveMessagesToThreadParams): Promise<MoveMessagesToThreadResult> {
    return this.moveMessagesToThreadWithAuthority({ kind: "internal" }, params)
  }

  async moveMessagesToThreadForPrincipal(
    principal: StreamWritePrincipal,
    params: MoveMessagesToThreadParams
  ): Promise<MoveMessagesToThreadResult> {
    return this.moveMessagesToThreadWithAuthority({ kind: "principal", principal }, params)
  }

  private async moveMessagesToThreadWithAuthority(
    authority: MessageMutationAuthority,
    params: MoveMessagesToThreadParams
  ): Promise<MoveMessagesToThreadResult> {
    const uniqueMessageIds = Array.from(new Set(params.messageIds))
    if (uniqueMessageIds.length === 0) {
      throw new HttpError("At least one message is required", { status: 400, code: "NO_MESSAGES_SELECTED" })
    }

    return withTransaction(this.pool, async (client) => {
      const lease = await OperationLeaseRepository.consume(client, {
        id: params.leaseKey,
        workspaceId: params.workspaceId,
        userId: params.actorId,
        operationType: MOVE_MESSAGES_TO_THREAD_OPERATION,
      })
      if (!lease) {
        throw new HttpError("Move validation lease is missing or expired", {
          status: 409,
          code: "MOVE_LEASE_REQUIRED",
        })
      }
      const expectedLeasePayload = canonicalMoveLeasePayload({
        sourceStreamId: params.sourceStreamId,
        targetMessageId: params.targetMessageId,
        messageIds: uniqueMessageIds,
      })
      if (!payloadsEqual(lease.payload, expectedLeasePayload)) {
        throw new HttpError("Move validation lease does not match this request", {
          status: 409,
          code: "MOVE_LEASE_MISMATCH",
        })
      }

      const existingDestination = await StreamRepository.findByAnchor(
        client,
        params.workspaceId,
        params.sourceStreamId,
        params.targetMessageId
      )
      const streamIds = [params.sourceStreamId, ...(existingDestination ? [existingDestination.id] : [])]
      if (authority.kind === "principal") {
        await assertStreamsWritable(client, {
          workspaceId: params.workspaceId,
          streamIds,
          principal: authority.principal,
        })
      } else {
        await lockMessageCountStreams(client, params.workspaceId, streamIds)
      }

      const sourceStream = await StreamRepository.findById(client, params.workspaceId, params.sourceStreamId)
      if (!sourceStream) {
        throw new StreamNotFoundError()
      }
      if (sourceStream.archivedAt) {
        throw new HttpError("Cannot move messages from an archived stream", { status: 403, code: "STREAM_ARCHIVED" })
      }
      await assertNotShared(client, params.workspaceId, sourceStream)

      // eslint-disable-next-line threa/stream-membership-calls -- membership, not access: moving messages needs root membership, stricter than read access
      const isMember = await StreamMemberRepository.isMember(
        client,
        params.workspaceId,
        sourceStream.rootStreamId ?? sourceStream.id,
        params.actorId
      )
      if (!isMember) {
        throw new HttpError("Not a member of this stream", { status: 403, code: "NOT_STREAM_MEMBER" })
      }

      const targetMessage = await MessageRepository.findByIdForUpdate(
        client,
        params.workspaceId,
        params.targetMessageId
      )
      if (
        !targetMessage ||
        targetMessage.streamId !== params.sourceStreamId ||
        targetMessage.deletedAt ||
        uniqueMessageIds.includes(targetMessage.id)
      ) {
        throw new MessageNotFoundError()
      }

      const selectedMessages = await MessageRepository.findByIdsForUpdate(client, params.workspaceId, uniqueMessageIds)
      if (selectedMessages.length !== uniqueMessageIds.length) {
        throw new MessageNotFoundError()
      }
      if (selectedMessages.some((message) => message.streamId !== params.sourceStreamId || message.deletedAt)) {
        throw new HttpError("Selected messages must be active messages in the source stream", {
          status: 400,
          code: "INVALID_MOVE_SELECTION",
        })
      }
      if (selectedMessages.some((message) => message.sequence <= targetMessage.sequence)) {
        throw new HttpError("Messages can only be moved onto a preceding message", {
          status: 400,
          code: "TARGET_MUST_PRECEDE_SELECTION",
        })
      }

      const rootStreamId = sourceStream.rootStreamId ?? sourceStream.id
      const rootStream =
        rootStreamId === sourceStream.id
          ? sourceStream
          : await StreamRepository.findById(client, sourceStream.workspaceId, rootStreamId)
      if (!rootStream) {
        throw new StreamNotFoundError()
      }
      const inheritedVisibility = rootStream.visibility
      const inheritedCompanionMode =
        rootStream.type === StreamTypes.SCRATCHPAD ? rootStream.companionMode : CompanionModes.OFF
      const inheritedCompanionPersonaId =
        rootStream.type === StreamTypes.SCRATCHPAD ? (rootStream.companionPersonaId ?? undefined) : undefined

      const { stream: destinationThread, created } = await StreamRepository.insertThreadOrFind(client, {
        id: generateStreamId(),
        workspaceId: params.workspaceId,
        type: StreamTypes.THREAD,
        parentStreamId: params.sourceStreamId,
        parentAnchorId: params.targetMessageId,
        rootStreamId,
        visibility: inheritedVisibility,
        companionMode: inheritedCompanionMode,
        companionPersonaId: inheritedCompanionPersonaId,
        createdBy: params.actorId,
      })
      if (destinationThread.archivedAt) {
        throw new HttpError("Cannot move messages into an archived thread", { status: 403, code: "THREAD_ARCHIVED" })
      }

      await StreamMemberRepository.insert(client, params.workspaceId, destinationThread.id, params.actorId)
      if (targetMessage.authorType === AuthorTypes.USER && targetMessage.authorId !== params.actorId) {
        await StreamMemberRepository.insert(client, params.workspaceId, destinationThread.id, targetMessage.authorId)
      }

      const sourceEvents = await StreamEventRepository.findMessageCreatedByMessageIdsForUpdate(
        client,
        params.workspaceId,
        params.sourceStreamId,
        uniqueMessageIds
      )
      if (sourceEvents.length !== uniqueMessageIds.length) {
        throw new HttpError("Could not find source events for all selected messages", {
          status: 409,
          code: "MOVE_SOURCE_EVENTS_MISSING",
        })
      }

      const agentSessionIds = await MessageRepository.findAgentSessionIdsForMessages(client, {
        workspaceId: params.workspaceId,
        sourceStreamId: params.sourceStreamId,
        messageIds: uniqueMessageIds,
      })
      const sourceAgentSessionEvents = await StreamEventRepository.findAgentSessionEventsBySessionIdsForUpdate(
        client,
        params.workspaceId,
        params.sourceStreamId,
        agentSessionIds
      )
      const movableEvents = [
        ...sourceEvents.map((event) => ({
          kind: "message" as const,
          event,
          messageId: (event.payload as MessageCreatedPayload).messageId,
        })),
        ...sourceAgentSessionEvents.map((event) => ({
          kind: "agent_session" as const,
          event,
        })),
      ].sort((left, right) => {
        if (left.event.sequence < right.event.sequence) return -1
        if (left.event.sequence > right.event.sequence) return 1
        return left.event.id.localeCompare(right.event.id)
      })

      await adjustStreamMessageCount(client, params.workspaceId, destinationThread.id, uniqueMessageIds.length)
      await adjustStreamMessageCount(client, params.workspaceId, params.sourceStreamId, -uniqueMessageIds.length)

      const nextSequencePairs = await StreamEventRepository.getNextSequencePairs(
        client,
        params.workspaceId,
        destinationThread.id,
        { total: movableEvents.length, messages: sourceEvents.length }
      )
      const updates: MoveMessageSequenceUpdate[] = []
      const agentSessionEventUpdates: MoveEventIdSequenceUpdate[] = []
      movableEvents.forEach((entry, index) => {
        const pair = nextSequencePairs[index]
        if (entry.kind === "message") {
          updates.push({
            messageId: entry.messageId,
            sequence: pair.sequence,
            broadcastSequence: pair.broadcastSequence,
          })
        } else {
          agentSessionEventUpdates.push({
            eventId: entry.event.id,
            sequence: pair.sequence,
            broadcastSequence: pair.broadcastSequence,
          })
        }
      })

      const vacatedBroadcastSequences = movableEvents
        .map((entry) => entry.event.broadcastSequence)
        .filter((value): value is bigint => value !== null)
        .map((value) => value.toString())

      const destinationTombstoneId = eventId()

      const movedAt = new Date()
      const movedEvents = await StreamEventRepository.moveMessageCreatedEvents(client, params.workspaceId, {
        sourceStreamId: params.sourceStreamId,
        destinationStreamId: destinationThread.id,
        updates,
        movedFrom: {
          sourceStreamSlug: sourceStream.slug,
          sourceStreamDisplayName: sourceStream.displayName,
          movedAt: movedAt.toISOString(),
          movedBy: params.actorId,
          movedByType: AuthorTypes.USER,
          moveTombstoneId: destinationTombstoneId,
        },
      })
      const movedAgentSessionEvents = await StreamEventRepository.moveEventsById(client, params.workspaceId, {
        sourceStreamId: params.sourceStreamId,
        destinationStreamId: destinationThread.id,
        updates: agentSessionEventUpdates,
      })
      await MessageRepository.moveToStream(client, params.workspaceId, destinationThread.id, updates)

      await SparseReadRepository.rehomeReads(client, {
        workspaceId: params.workspaceId,
        sourceStreamId: params.sourceStreamId,
        destinationStreamId: destinationThread.id,
        messageIds: uniqueMessageIds,
      })
      await ReadStateRepository.repointForMovedEvents(
        client,
        params.workspaceId,
        params.sourceStreamId,
        movableEvents.map((entry) => ({ eventId: entry.event.id, sequence: entry.event.sequence }))
      )

      const rescopedDrafts = await DraftsRepository.rescopeByScope(client, {
        workspaceId: params.workspaceId,
        fromScope: draftThreadScope(params.targetMessageId),
        toScope: draftStreamScope(destinationThread.id),
        rootStreamId,
      })
      if (rescopedDrafts.length > 0) {
        await OutboxRepository.insertMany(
          client,
          rescopedDrafts.map((draft) => ({
            eventType: "draft:upserted" as const,
            payload: {
              workspaceId: params.workspaceId,
              targetUserId: draft.userId,
              draft: toDraftView(draft),
            },
          }))
        )
      }

      await StreamContextRepository.reparentMessages(
        client,
        params.workspaceId,
        updates.map((update) => ({ messageId: update.messageId, sequence: update.sequence })),
        destinationThread.id,
        destinationThread.rootStreamId ?? rootStreamId
      )

      if (created && sourceStream.e2eEnabled !== true) {
        await StreamContextRepository.insertMany(client, [
          {
            id: streamContextItemId(),
            workspaceId: params.workspaceId,
            streamId: params.sourceStreamId,
            rootStreamId,
            category: "thread",
            refKind: "thread",
            refId: destinationThread.id,
            groupKey: destinationThread.id,
            sourceMessageId: targetMessage.id,
            authorId: targetMessage.authorId,
            occurredAt: targetMessage.createdAt,
            sequence: targetMessage.sequence,
            snippet: contextSnippet(targetMessage.contentMarkdown),
            detail: {},
          },
        ])
      }

      await MessageRepository.updateStreamScopedReferences(client, {
        workspaceId: params.workspaceId,
        sourceStreamId: params.sourceStreamId,
        destinationStreamId: destinationThread.id,
        messageIds: uniqueMessageIds,
      })
      await StreamRepository.moveChildThreadsToParent(client, {
        workspaceId: params.workspaceId,
        sourceParentStreamId: params.sourceStreamId,
        destinationParentStreamId: destinationThread.id,
        parentMessageIds: uniqueMessageIds,
      })

      const updatedDestThread = await StreamRepository.bumpThreadReplyCount(
        client,
        destinationThread.workspaceId,
        destinationThread.id,
        uniqueMessageIds.length
      )
      const projectedDestinationThread = updatedDestThread ?? destinationThread
      await this.emitThreadUpdate(client, projectedDestinationThread)

      const parentReplyCount = updatedDestThread?.replyCount ?? uniqueMessageIds.length
      const parentThreadSummary = await StreamRepository.findThreadSummaryByParentMessage(
        client,
        destinationThread.workspaceId,
        destinationThread.parentStreamId ?? params.sourceStreamId,
        params.targetMessageId
      )

      if (isThreadReplyStream(sourceStream)) {
        const updatedSourceThread = await StreamRepository.bumpThreadReplyCount(
          client,
          sourceStream.workspaceId,
          sourceStream.id,
          -uniqueMessageIds.length
        )
        await this.emitThreadUpdate(client, updatedSourceThread ?? sourceStream)
      }

      if (created) {
        await OutboxRepository.insert(client, "stream:created", {
          workspaceId: params.workspaceId,
          streamId: projectedDestinationThread.id,
          stream: projectedDestinationThread,
        })
      }

      const orderedSelectedMessages = [...selectedMessages].sort((a, b) => {
        if (a.sequence < b.sequence) return -1
        if (a.sequence > b.sequence) return 1
        return 0
      })
      const movedMessagePreviews: MovedMessagePreview[] = orderedSelectedMessages.map((message) => ({
        id: message.id,
        authorId: message.authorId,
        authorType: message.authorType,
        contentMarkdown: truncateCodePoints(message.contentMarkdown, MOVED_MESSAGE_PREVIEW_CHAR_CAP, "…"),
        createdAt: message.createdAt.toISOString(),
      }))
      const tombstonePayload: MessagesMovedEventPayload = {
        sourceStreamId: params.sourceStreamId,
        sourceStreamSlug: sourceStream.slug,
        sourceStreamDisplayName: sourceStream.displayName,
        destinationStreamId: destinationThread.id,
        destinationStreamSlug: destinationThread.slug,
        destinationStreamDisplayName: destinationThread.displayName,
        messages: movedMessagePreviews,
      }
      await StreamEventRepository.removeFromMessageOrdinal(
        client,
        params.workspaceId,
        params.sourceStreamId,
        sourceEvents.length
      )
      const sourceTombstone = await StreamEventRepository.insert(client, {
        id: eventId(),
        workspaceId: params.workspaceId,
        streamId: params.sourceStreamId,
        eventType: "messages:moved",
        payload: { ...tombstonePayload, vacatedBroadcastSequences } satisfies MessagesMovedEventPayload,
        actorId: params.actorId,
        actorType: AuthorTypes.USER,
        createdAt: movedAt,
      })
      const destinationTombstone = await StreamEventRepository.insert(client, {
        id: destinationTombstoneId,
        workspaceId: params.workspaceId,
        streamId: destinationThread.id,
        eventType: "messages:moved",
        payload: tombstonePayload,
        actorId: params.actorId,
        actorType: AuthorTypes.USER,
        createdAt: movedAt,
      })

      const orderedDestinationEvents = [...movedEvents, ...movedAgentSessionEvents, destinationTombstone].sort(
        (a, b) => {
          if (a.sequence < b.sequence) return -1
          if (a.sequence > b.sequence) return 1
          return a.id.localeCompare(b.id)
        }
      )

      const movedMemoIdsByMessage = new Map(selectedMessages.map((m) => [m.id, collectMemoEmbedIds(m.contentJson)]))
      const movedMemoIds = [...new Set([...movedMemoIdsByMessage.values()].flat())]
      if (movedMemoIds.length > 0) {
        const movedSummaries = await MemoRepository.findEmbedSummaries(
          client,
          threaMemoryQueries,
          params.workspaceId,
          movedMemoIds,
          destinationThread.rootStreamId ?? destinationThread.id
        )
        for (const event of orderedDestinationEvents) {
          if (event.eventType !== "message_created") continue
          const payload = event.payload as { messageId?: string; memoEmbeds?: MemoEmbedSummary[] }
          const ids = payload.messageId ? movedMemoIdsByMessage.get(payload.messageId) : undefined
          if (!ids) continue
          const resolved = ids.map((id) => movedSummaries.get(id)).filter((s): s is MemoEmbedSummary => s !== undefined)
          if (resolved.length > 0) payload.memoEmbeds = resolved
          else delete payload.memoEmbeds
        }
      }

      const serializedDestinationEvents = orderedDestinationEvents.map(
        (event) => serializeBigInt(event) as unknown as WireStreamEvent
      )
      const removedEventIds = [...movedEvents, ...movedAgentSessionEvents].map((event) => event.id)
      const serializedSourceTombstone = serializeBigInt(sourceTombstone) as unknown as WireStreamEvent

      const sourceMessageCounts = await StreamEventRepository.countMessagesByStreamBatch(client, params.workspaceId, [
        params.sourceStreamId,
      ])
      const sourceMessageOrdinal = sourceMessageCounts.get(params.sourceStreamId) ?? 0

      const movedShareRefs = new Map<string, SharedMessageRef>()
      for (const message of selectedMessages) {
        collectSharedMessageRefs(message.contentJson, movedShareRefs)
      }
      const movedSlotMaps =
        movedShareRefs.size > 0
          ? toDualSlotMaps(
              await hydrateSharedMessageRefsForRoom(
                client,
                params.workspaceId,
                destinationThread.id,
                movedShareRefs.values()
              )
            )
          : undefined

      await OutboxRepository.insert(client, "messages:moved", {
        workspaceId: params.workspaceId,
        streamId: params.sourceStreamId,
        sourceStreamId: params.sourceStreamId,
        destinationStreamId: destinationThread.id,
        targetMessageId: params.targetMessageId,
        movedMessageIds: uniqueMessageIds,
        thread: projectedDestinationThread,
        events: serializedDestinationEvents,
        removedEventIds,
        sourceTombstoneEvent: serializedSourceTombstone,
        parentReplyCount,
        parentThreadSummary,
        sourceMessageOrdinal,
        ...(movedSlotMaps && { slots: movedSlotMaps.slots, sharedMessages: movedSlotMaps.sharedMessages }),
      })

      return {
        sourceStreamId: params.sourceStreamId,
        destinationStreamId: destinationThread.id,
        targetMessageId: params.targetMessageId,
        movedMessageIds: uniqueMessageIds,
        thread: projectedDestinationThread,
        events: serializedDestinationEvents,
        removedEventIds,
        sourceTombstoneEvent: serializedSourceTombstone,
      }
    })
  }

  async validateMoveMessagesToThread(params: ValidateMoveMessagesToThreadParams): Promise<{
    leaseKey: string
    expiresAt: string
    destinationStreamId: string | null
    messageCount: number
  }> {
    const uniqueMessageIds = Array.from(new Set(params.messageIds))
    if (uniqueMessageIds.length === 0) {
      throw new HttpError("At least one message is required", { status: 400, code: "NO_MESSAGES_SELECTED" })
    }

    return withTransaction(this.pool, async (client) => {
      const sourceStream = await StreamRepository.findById(client, params.workspaceId, params.sourceStreamId)
      if (!sourceStream) {
        throw new StreamNotFoundError()
      }
      if (sourceStream.archivedAt) {
        throw new HttpError("Cannot move messages from an archived stream", { status: 403, code: "STREAM_ARCHIVED" })
      }
      await assertNotShared(client, params.workspaceId, sourceStream)

      // eslint-disable-next-line threa/stream-membership-calls -- membership, not access: moving messages needs root membership, stricter than read access
      const isMember = await StreamMemberRepository.isMember(
        client,
        params.workspaceId,
        sourceStream.rootStreamId ?? sourceStream.id,
        params.actorId
      )
      if (!isMember) {
        throw new HttpError("Not a member of this stream", { status: 403, code: "NOT_STREAM_MEMBER" })
      }

      const targetMessage = await MessageRepository.findById(client, params.workspaceId, params.targetMessageId)
      if (
        !targetMessage ||
        targetMessage.streamId !== params.sourceStreamId ||
        targetMessage.deletedAt ||
        uniqueMessageIds.includes(targetMessage.id)
      ) {
        throw new MessageNotFoundError()
      }

      const selectedMessagesMap = await MessageRepository.findByIds(client, params.workspaceId, uniqueMessageIds)
      const selectedMessages = uniqueMessageIds
        .map((id) => selectedMessagesMap.get(id))
        .filter((message): message is Message => !!message)
      if (selectedMessages.length !== uniqueMessageIds.length) {
        throw new MessageNotFoundError()
      }
      if (selectedMessages.some((message) => message.streamId !== params.sourceStreamId || message.deletedAt)) {
        throw new HttpError("Selected messages must be active messages in the source stream", {
          status: 400,
          code: "INVALID_MOVE_SELECTION",
        })
      }
      if (selectedMessages.some((message) => message.sequence <= targetMessage.sequence)) {
        throw new HttpError("Messages can only be moved onto a preceding message", {
          status: 400,
          code: "TARGET_MUST_PRECEDE_SELECTION",
        })
      }

      const existingThread = await StreamRepository.findByAnchor(
        client,
        params.workspaceId,
        params.sourceStreamId,
        params.targetMessageId
      )
      if (existingThread?.archivedAt) {
        throw new HttpError("Cannot move messages into an archived thread", {
          status: 403,
          code: "THREAD_ARCHIVED",
        })
      }
      const lease = await OperationLeaseRepository.create(client, {
        workspaceId: params.workspaceId,
        userId: params.actorId,
        operationType: MOVE_MESSAGES_TO_THREAD_OPERATION,
        payload: canonicalMoveLeasePayload({
          sourceStreamId: params.sourceStreamId,
          targetMessageId: params.targetMessageId,
          messageIds: uniqueMessageIds,
        }),
      })

      return {
        leaseKey: lease.id,
        expiresAt: lease.expiresAt.toISOString(),
        destinationStreamId: existingThread?.id ?? null,
        messageCount: uniqueMessageIds.length,
      }
    })
  }

  async addReactionInternal(params: AddReactionParams): Promise<ReactionResult | null> {
    return this.addReactionWithAuthority({ kind: "internal" }, params)
  }

  async addReactionForPrincipal(
    principal: StreamWritePrincipal,
    params: AddReactionParams
  ): Promise<ReactionResult | null> {
    return this.addReactionWithAuthority({ kind: "principal", principal }, params)
  }

  private async addReactionWithAuthority(
    authority: MessageMutationAuthority,
    params: AddReactionParams
  ): Promise<ReactionResult | null> {
    const actorType = params.actorType ?? AuthorTypes.USER
    let streamId =
      authority.kind === "principal"
        ? ((await MessageRepository.findById(this.pool, params.workspaceId, params.messageId))?.streamId ??
          params.streamId)
        : params.streamId
    for (let attempt = 0; attempt < 3; attempt++) {
      params = { ...params, streamId }
      const result = await this.withPlacementRecovery(
        params.workspaceId,
        params.messageId,
        streamId,
        async (client) => {
          if (authority.kind === "principal") {
            await assertStreamWritable(client, {
              workspaceId: params.workspaceId,
              streamId: params.streamId,
              principal: authority.principal,
            })
          }
          const existing = await MessageRepository.findByIdForUpdate(client, params.workspaceId, params.messageId)
          if (!existing || existing.deletedAt) return { kind: "done" as const, value: null }
          if (existing.streamId !== streamId) return { kind: "retry" as const, streamId: existing.streamId }
          const { message, changed } = await MessageRepository.addReaction(
            client,
            params.workspaceId,
            params.messageId,
            params.emoji,
            params.userId
          )
          const event = changed
            ? await StreamEventRepository.insert(client, {
                id: eventId(),
                workspaceId: params.workspaceId,
                streamId: params.streamId,
                eventType: "reaction_added",
                payload: {
                  messageId: params.messageId,
                  emoji: params.emoji,
                  userId: params.userId,
                } satisfies ReactionPayload,
                actorId: params.userId,
                actorType,
              })
            : null

          if (message && actorType === AuthorTypes.USER) {
            await settleMessagesOnEngagement(client, params.workspaceId, [params.messageId])

            const inboxClearMode = await resolveInboxClearMode(client, params.workspaceId, params.userId)
            if (inboxClearMode === "interaction") {
              await releaseInboxHold(client, params.workspaceId, params.userId, [streamId])
            }
          }

          if (event) {
            await OutboxRepository.insert(client, "reaction:added", {
              workspaceId: params.workspaceId,
              streamId: params.streamId,
              messageId: params.messageId,
              emoji: params.emoji,
              userId: params.userId,
              actorType,
              sequence: event.sequence.toString(),
            })
          }

          return { kind: "done" as const, value: message && { message, sequence: event?.sequence ?? null } }
        }
      )
      if (result.kind === "done") return result.value
      streamId = result.streamId
    }
    throw new Error(`Message ${params.messageId} placement changed too many times`)
  }

  async removeReactionInternal(params: RemoveReactionParams): Promise<ReactionResult | null> {
    return this.removeReactionWithAuthority({ kind: "internal" }, params)
  }

  async removeReactionForPrincipal(
    principal: StreamWritePrincipal,
    params: RemoveReactionParams
  ): Promise<ReactionResult | null> {
    return this.removeReactionWithAuthority({ kind: "principal", principal }, params)
  }

  private async removeReactionWithAuthority(
    authority: MessageMutationAuthority,
    params: RemoveReactionParams
  ): Promise<ReactionResult | null> {
    const actorType = params.actorType ?? AuthorTypes.USER
    let streamId =
      authority.kind === "principal"
        ? ((await MessageRepository.findById(this.pool, params.workspaceId, params.messageId))?.streamId ??
          params.streamId)
        : params.streamId
    for (let attempt = 0; attempt < 3; attempt++) {
      params = { ...params, streamId }
      const result = await this.withPlacementRecovery(
        params.workspaceId,
        params.messageId,
        streamId,
        async (client) => {
          if (authority.kind === "principal") {
            await assertStreamWritable(client, {
              workspaceId: params.workspaceId,
              streamId: params.streamId,
              principal: authority.principal,
            })
          }
          const existing = await MessageRepository.findByIdForUpdate(client, params.workspaceId, params.messageId)
          if (!existing || existing.deletedAt) return { kind: "done" as const, value: null }
          if (existing.streamId !== streamId) return { kind: "retry" as const, streamId: existing.streamId }
          const { message, changed } = await MessageRepository.removeReaction(
            client,
            params.workspaceId,
            params.messageId,
            params.emoji,
            params.userId
          )
          if (changed) {
            const event = await StreamEventRepository.insert(client, {
              id: eventId(),
              workspaceId: params.workspaceId,
              streamId: params.streamId,
              eventType: "reaction_removed",
              payload: {
                messageId: params.messageId,
                emoji: params.emoji,
                userId: params.userId,
              } satisfies ReactionPayload,
              actorId: params.userId,
              actorType,
            })
            await OutboxRepository.insert(client, "reaction:removed", {
              workspaceId: params.workspaceId,
              streamId: params.streamId,
              messageId: params.messageId,
              emoji: params.emoji,
              userId: params.userId,
              actorType,
              sequence: event.sequence.toString(),
            })
            return { kind: "done" as const, value: message && { message, sequence: event.sequence } }
          }

          return { kind: "done" as const, value: message && { message, sequence: null } }
        }
      )
      if (result.kind === "done") return result.value
      streamId = result.streamId
    }
    throw new Error(`Message ${params.messageId} placement changed too many times`)
  }

  async getMessages(
    workspaceId: string,
    streamId: string,
    options?: { limit?: number; beforeSequence?: bigint; afterSequence?: bigint }
  ): Promise<Message[]> {
    return MessageRepository.list(this.pool, workspaceId, streamId, options)
  }

  async getMessageById(workspaceId: string, messageId: string): Promise<Message | null> {
    return MessageRepository.findById(this.pool, workspaceId, messageId)
  }

  async listUnsharedReferences(workspaceId: string, userId: string): Promise<UnsharedReference[]> {
    const refs = await ShareService.listUnsharedReferences(this.pool, workspaceId, userId)
    return refs.map((ref) => ({
      messageId: ref.shareMessageId,
      streamId: ref.streamId,
      sourceMessageId: ref.sourceMessageId,
      flavor: ref.flavor,
    }))
  }

  async shareUnsharedReferences(params: { workspaceId: string; messageId: string; userId: string }): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const message = await MessageRepository.findByIdForUpdate(client, params.workspaceId, params.messageId)
      if (!message || message.deletedAt) throw new MessageNotFoundError()
      if (!(await checkStreamAccess(client, message.streamId, params.workspaceId, params.userId))) {
        throw new MessageNotFoundError()
      }
      if (message.authorId !== params.userId) {
        throw new HttpError("Can only share references in your own messages", { status: 403, code: "FORBIDDEN" })
      }

      const sourceMessageIds = await ShareService.grantUnsharedReferences({
        client,
        workspaceId: params.workspaceId,
        shareMessageId: message.id,
        userId: params.userId,
      })
      if (sourceMessageIds.length === 0) return

      await OutboxRepository.insert(client, "message:shares_granted", {
        workspaceId: params.workspaceId,
        streamId: message.streamId,
        messageId: message.id,
        sourceMessageIds,
      })
    })
  }

  async listEvents(
    workspaceId: string,
    streamId: string,
    filters?: {
      types?: EventType[]
      limit?: number
      afterSequence?: bigint
      beforeSequence?: bigint
      viewerId?: string
    }
  ): Promise<StreamEvent[]> {
    return StreamEventRepository.list(this.pool, workspaceId, streamId, filters)
  }

  async listEventsAround(
    workspaceId: string,
    streamId: string,
    targetId: string,
    options?: { idType?: "event" | "message"; limit?: number; viewerId?: string }
  ): Promise<{ events: StreamEvent[]; hasOlder: boolean; hasNewer: boolean }> {
    return withClient(this.pool, async (client) => {
      let targetEvent: StreamEvent | null = null
      if (!options?.idType || options.idType === "event") {
        targetEvent = await StreamEventRepository.findById(client, workspaceId, targetId)
        if (targetEvent && targetEvent.streamId !== streamId) targetEvent = null
      }
      if (!targetEvent && options?.idType !== "event") {
        targetEvent = await StreamEventRepository.findByMessageId(client, workspaceId, streamId, targetId)
      }
      if (!targetEvent) {
        return { events: [], hasOlder: false, hasNewer: false }
      }
      return StreamEventRepository.listAround(client, workspaceId, streamId, targetEvent.sequence, options)
    })
  }

  async listEventsAroundDate(
    workspaceId: string,
    streamId: string,
    date: Date,
    options?: { limit?: number; viewerId?: string }
  ): Promise<{ events: StreamEvent[]; hasOlder: boolean; hasNewer: boolean; anchorMessageId: string | null }> {
    return withClient(this.pool, async (client) => {
      const anchor = await StreamEventRepository.findDateJumpAnchor(client, workspaceId, streamId, date)
      if (!anchor) {
        return { events: [], hasOlder: false, hasNewer: false, anchorMessageId: null }
      }
      const around = await StreamEventRepository.listAround(client, workspaceId, streamId, anchor.sequence, options)
      const anchorMessageId = (anchor.payload as { messageId?: string })?.messageId ?? null
      return { ...around, anchorMessageId }
    })
  }

  async getMessageVersions(workspaceId: string, messageId: string): Promise<MessageVersion[]> {
    return MessageVersionRepository.listByMessageId(this.pool, workspaceId, messageId)
  }

  async getMessagesByIds(workspaceId: string, messageIds: string[]): Promise<Map<string, Message>> {
    return withClient(this.pool, (client) => MessageRepository.findByIds(client, workspaceId, messageIds))
  }

  async findByMetadata(params: {
    workspaceId: string
    streamIds: string[]
    filter: Record<string, string>
    streamId?: string
    limit?: number
  }): Promise<Message[]> {
    return MessageRepository.findByMetadata(this.pool, params)
  }

  async getLatestSequence(workspaceId: string, streamId: string): Promise<bigint | null> {
    return StreamEventRepository.getLatestSequence(this.pool, workspaceId, streamId)
  }

  private async refreshMemoEmbeds(
    messagesMap: Map<string, Message>,
    messageIdsWithKey: Set<string>,
    sourceStreamByMessage: ReadonlyMap<string, string>,
    scope: { workspaceId: string } & ({ streamId: string } | { streamIds: string[] })
  ): Promise<Map<string, MemoEmbedSummary[]>> {
    const refreshed = new Map<string, MemoEmbedSummary[]>()

    const edited = [...messagesMap.values()].filter((m) => m.editedAt && !m.deletedAt)
    const citing = [...messagesMap.values()]
      .filter((m) => !m.editedAt && !m.deletedAt)
      .map((m) => [m.id, collectMemoEmbedIds(m.contentJson)] as const)
      .filter(([, ids]) => ids.length > 0)
    if (edited.length === 0 && citing.length === 0) return refreshed

    const byMessage = new Map([...edited.map((m) => [m.id, collectMemoEmbedIds(m.contentJson)] as const), ...citing])
    const editedIds = new Set(edited.map((m) => m.id))
    const scopeStreamIds = new Set("streamIds" in scope ? scope.streamIds : [scope.streamId])
    const memoIdsByStream = new Map<string, Set<string>>()
    for (const [messageId, ids] of byMessage) {
      const streamId = sourceStreamByMessage.get(messageId)
      if (!streamId || !scopeStreamIds.has(streamId)) {
        throw new Error("Memo embed message is outside bootstrap stream scope")
      }
      if (ids.length === 0) continue
      const streamMemoIds = memoIdsByStream.get(streamId) ?? new Set<string>()
      for (const id of ids) streamMemoIds.add(id)
      memoIdsByStream.set(streamId, streamMemoIds)
    }
    const summariesByStream = await resolveMemoSummariesByStream(this.pool, scope.workspaceId, memoIdsByStream)
    for (const [messageId, ids] of byMessage) {
      const summaries = summariesByStream.get(sourceStreamByMessage.get(messageId)!)
      const resolved = ids.map((id) => summaries?.get(id)).filter((s): s is MemoEmbedSummary => s !== undefined)
      const mustSet = editedIds.has(messageId) || messageIdsWithKey.has(messageId)
      if (!mustSet && resolved.length === 0) continue
      refreshed.set(messageId, resolved)
    }
    return refreshed
  }

  private async loadAttachmentRefresh(
    messageCreatedEvents: StreamEvent[],
    workspaceId: string
  ): Promise<(attachments: AttachmentSummary[] | undefined) => AttachmentSummary[] | undefined> {
    const refreshAttachmentIds = [
      ...new Set(
        messageCreatedEvents.flatMap((e) =>
          ((e.payload as MessageCreatedPayload).attachments ?? [])
            .filter(
              (a) =>
                a.processingStatus !== undefined ||
                a.safetyStatus !== undefined ||
                a.uploadStatus !== undefined ||
                a.audio !== undefined
            )
            .map((a) => a.id)
        )
      ),
    ]
    let attachmentRowById = new Map<string, Attachment>()
    let uploadRowByAttachmentId = new Map<string, AttachmentUpload>()
    if (refreshAttachmentIds.length > 0) {
      await withClient(this.pool, async (client) => {
        const rows = await AttachmentRepository.findByIds(client, workspaceId, refreshAttachmentIds)
        attachmentRowById = new Map(rows.map((a) => [a.id, a]))
        const pendingRows = rows.filter((a) => !isAttachmentSafeForSharing(a.safetyStatus))
        if (pendingRows.length > 0) {
          uploadRowByAttachmentId = await AttachmentUploadRepository.findByAttachmentIds(
            client,
            workspaceId,
            pendingRows.map((a) => a.id)
          )
        }
      })
    }

    return (attachments) => {
      const refreshed = attachments?.map((a) => {
        const row = attachmentRowById.get(a.id)
        if (!row) return a
        let next = a
        if (a.processingStatus !== undefined && row.processingStatus !== a.processingStatus) {
          next = { ...next, processingStatus: row.processingStatus }
        }
        if (a.audio !== undefined) {
          const audio = toAttachmentSummary(row).audio
          if (
            audio &&
            (audio.status !== a.audio.status ||
              audio.durationMs !== a.audio.durationMs ||
              audio.waveform !== a.audio.waveform ||
              audio.normalized !== a.audio.normalized)
          ) {
            next = { ...next, audio }
          }
        }
        if (a.safetyStatus !== undefined || a.uploadStatus !== undefined) {
          const safetyStatus = isAttachmentSafeForSharing(row.safetyStatus) ? undefined : row.safetyStatus
          const uploadStatus = uploadRowByAttachmentId.get(a.id)?.status
          if (safetyStatus !== a.safetyStatus || uploadStatus !== a.uploadStatus) {
            const { safetyStatus: _staleSafety, uploadStatus: _staleUpload, ...rest } = next
            next = { ...rest, ...(safetyStatus && { safetyStatus }), ...(uploadStatus && { uploadStatus }) }
          }
        }
        return next
      })
      return refreshed?.some((a, i) => a !== attachments![i]) ? refreshed : undefined
    }
  }

  async refreshMessageState(workspaceId: string, events: StreamEvent[]): Promise<StreamEvent[]> {
    const messageIds = [
      ...new Set(events.filter(isMessageContentEvent).map((e) => (e.payload as MessageContentPayload).messageId)),
    ]
    const [refresh, messagesMap] = await Promise.all([
      this.loadAttachmentRefresh(
        events.filter((e) => e.eventType === "message_created"),
        workspaceId
      ),
      messageIds.length > 0 ? this.getMessagesByIds(workspaceId, messageIds) : new Map<string, Message>(),
    ])
    return events.map((event) => {
      if (!isMessageContentEvent(event)) return event
      const deletedAt = messagesMap.get((event.payload as MessageContentPayload).messageId)?.deletedAt
      if (deletedAt) {
        return { ...event, payload: withoutDeletedContent(event.payload as MessageContentPayload, deletedAt) }
      }
      if (event.eventType !== "message_created") return event
      const payload = event.payload as MessageCreatedPayload
      const attachments = refresh(payload.attachments)
      return attachments ? { ...event, payload: { ...payload, attachments } } : event
    })
  }

  async enrichBootstrapEvents(
    events: StreamEvent[],
    threadDataMap: Map<string, { threadId: string; replyCount: number }>,
    threadSummaryMap: Map<string, ThreadSummary>,
    scope: { workspaceId: string } & ({ streamId: string } | { streamIds: string[] })
  ): Promise<StreamEvent[]> {
    const messageCreatedEvents = events.filter((e) => e.eventType === "message_created")
    const messageIds = messageCreatedEvents.map((e) => (e.payload as MessageCreatedPayload).messageId)

    const messagesMap =
      messageIds.length > 0 ? await this.getMessagesByIds(scope.workspaceId, messageIds) : new Map<string, Message>()

    const refreshAttachments = await this.loadAttachmentRefresh(messageCreatedEvents, scope.workspaceId)

    const startedSessionIds = events
      .filter((e) => e.eventType === "agent_session:started")
      .map((e) => (e.payload as { sessionId?: unknown }).sessionId)
      .filter((id): id is string => typeof id === "string")
    const runningSessionProgress =
      startedSessionIds.length > 0
        ? await AgentSessionRepository.findProgressSnapshotsByIds(this.pool, scope.workspaceId, startedSessionIds)
        : new Map()

    const messageIdsWithKey = new Set(
      messageCreatedEvents
        .filter((e) => (e.payload as MessageCreatedPayload).memoEmbeds !== undefined)
        .map((e) => (e.payload as MessageCreatedPayload).messageId)
    )
    const sourceStreamByMessage = new Map(
      messageCreatedEvents.map((event) => [(event.payload as MessageCreatedPayload).messageId, event.streamId])
    )
    const memoEmbedsByMessageId = await this.refreshMemoEmbeds(
      messagesMap,
      messageIdsWithKey,
      sourceStreamByMessage,
      scope
    )

    return events
      .filter((e) => e.eventType !== "message_edited" && e.eventType !== "message_deleted")
      .map((event) => {
        if (event.eventType === "agent_session:started") {
          const payload = event.payload as { sessionId?: string }
          const progress = payload.sessionId ? runningSessionProgress.get(payload.sessionId) : undefined
          return progress
            ? {
                ...event,
                payload: {
                  ...payload,
                  stepCount: progress.stepCount,
                  messageCount: progress.messageCount,
                  currentStepType: progress.currentStepType,
                },
              }
            : event
        }
        if (event.eventType !== "message_created" && THREAD_ANCHORABLE_EVENT_TYPES.includes(event.eventType)) {
          const threadData = threadDataMap.get(event.id)
          if (!threadData) return event
          const threadSummary = threadSummaryMap.get(event.id)
          return {
            ...event,
            payload: {
              ...(event.payload as Record<string, unknown>),
              threadId: threadData.threadId,
              replyCount: threadData.replyCount,
              ...(threadSummary ? { threadSummary } : {}),
            },
          }
        }
        if (event.eventType !== "message_created") return event
        const payload = event.payload as MessageCreatedPayload
        const threadData = threadDataMap.get(payload.messageId)
        const message = messagesMap.get(payload.messageId)

        const enrichments: Record<string, unknown> = {}
        if (message) {
          enrichments.revision = message.revision
        }
        if (threadData) {
          enrichments.threadId = threadData.threadId
          enrichments.replyCount = threadData.replyCount
        }
        const threadSummary = threadSummaryMap.get(payload.messageId)
        if (threadSummary) {
          enrichments.threadSummary = threadSummary
        }
        if (message?.deletedAt) {
          return { ...event, payload: { ...withoutDeletedContent(payload, message.deletedAt), ...enrichments } }
        }
        if (message?.editedAt) {
          enrichments.editedAt = message.editedAt.toISOString()
          enrichments.contentJson = message.contentJson
          enrichments.contentMarkdown = message.contentMarkdown
        }
        const refreshedMemoEmbeds = memoEmbedsByMessageId.get(payload.messageId)
        if (refreshedMemoEmbeds) enrichments.memoEmbeds = refreshedMemoEmbeds
        if (message?.reactions && Object.keys(message.reactions).length > 0) {
          enrichments.reactions = message.reactions
        }
        if (message?.sentVia) {
          enrichments.sentVia = message.sentVia
        }

        const refreshedAttachments = refreshAttachments(payload.attachments)
        if (refreshedAttachments) enrichments.attachments = refreshedAttachments

        if (Object.keys(enrichments).length === 0) return event
        return { ...event, payload: { ...payload, ...enrichments } }
      })
  }
}
