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
  /**
   * The revision `contentJson` is. `1` on emission; bootstrap enrichment
   * overlays the projection's current value alongside the edited body, so a
   * reference pinned from a rendered row pins what the viewer actually saw.
   */
  revision: number
  attachments?: AttachmentSummary[]
  sources?: SourceItem[]
  sessionId?: string
  /** Client-generated ID for deterministic optimistic→real event dedup on the frontend */
  clientMessageId?: string
  /** Present when the message was sent through the API with a user or bot key: "api_key:<id>" */
  sentVia?: string
  /** External references attached by the sender (string->string). Omitted when empty. */
  metadata?: Record<string, string>
  /**
   * The conversation this message declared at send time via an `existing`
   * directive (a board/panel reply, or a future "reply in conversation" action).
   * Lets the flat-timeline provenance chip render membership the instant the message
   * arrives, without waiting for the async conversation list to load. Only the
   * id is carried (messaging stays decoupled from conversation internals — no
   * topic read here); the frontend resolves the topic label from the same-root
   * conversation list the timeline already loads. Absent for `new`/thread-from-
   * message declarations (a fresh topic is chip-less) and for messages the async
   * extractor classifies later (Mechanism A's membership map still covers those).
   */
  declaredConversationId?: string
  /**
   * Populated at bootstrap enrichment time when this message has at least one
   * non-deleted reply. Not present on initial `message_created` emission (the
   * outbox path carries no replies yet).
   */
  threadSummary?: ThreadSummary
  /**
   * Set on messages originating in an E2E stream. When present,
   * `contentJson` / `contentMarkdown` are placeholder values and consumers
   * must decrypt the ciphertext via the matching recipient envelope entry to
   * recover the real payload. Plaintext consumers (outbox handlers, search
   * indexer) gate on `e2eStreams.isE2eStream` and short-circuit; the
   * frontend branches on the presence of `ciphertext` to drive the decrypt.
   */
  ciphertext?: string
  envelope?: unknown
  e2eVersion?: number
  /**
   * Card content for the memos this body references, so each embed card renders
   * complete on its first frame instead of fetching (INV-21, and the rule it
   * serves: content may change only when the memo changed). Omitted when the
   * body cites none. Ids the room can't uniformly read are absent — those cards
   * render the reference's own label and stay there.
   */
  memoEmbeds?: MemoEmbedSummary[]
}

export interface MessageEditedPayload {
  messageId: string
  contentJson: JSONContent
  contentMarkdown: string
  /** The revision this edit produced (the pre-edit revision + 1). */
  revision: number
  /**
   * Always present, empty array included — unlike the create payload. The client
   * applies an edit by spreading it over the stored payload, so an omitted key
   * would leave the pre-edit summaries in place: a removed reference would keep
   * its card content, and one swapped for another would show the wrong memo.
   */
  memoEmbeds: MemoEmbedSummary[]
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
  /**
   * Optional server-minted message id. Used by the enclave reply path, which
   * must know the id before sealing (the SSK envelope's AAD binds to it).
   * Omit for normal sends — a fresh id is generated.
   */
  id?: string
  authorId: string
  authorType: AuthorType
  contentJson: JSONContent
  contentMarkdown: string
  attachmentIds?: string[]
  sources?: SourceItem[]
  sessionId?: string
  /** Client-generated idempotency key to prevent duplicate sends on retry */
  clientMessageId?: string
  /** Indicator for messages sent via API (e.g. "api" for user-scoped keys) */
  sentVia?: string
  /** External references (string->string) attached to the message. Reserved prefix: `threa.*`. */
  metadata?: Record<string, string>
  /**
   * Declares the message's conversation, assigned synchronously in this send's
   * transaction by the injected {@link ConversationAssigner} (the extractor then
   * leaves it locked). Omit to let the async extractor infer the conversation.
   */
  conversation?: ConversationDirective
  /**
   * Present when the sharer has acknowledged a privacy warning in the
   * share modal. Backend still independently verifies whether the share
   * crosses a privacy boundary before consulting this flag.
   */
  confirmedPrivacyWarning?: boolean
  /** Scheduled fire: pre-consented share sources; an exposing share outside the set, or one the author can't read, sends unrecorded instead of 409/400. */
  consentedShareSourceIds?: ReadonlySet<string>
  /**
   * Pre-computed access scope used to authorize inline-attachment
   * references and cross-stream share/quote pointers. When omitted, the
   * gate falls back to membership lookups keyed by `authorId`, which is
   * correct for user-authored messages.
   *
   * Persona-authored messages MUST set this to the agent's
   * `accessibleStreamIds` from `AgentAccessSpec` — *not* the invoking
   * user's full reach. The spec is scope-restricted: from a channel the
   * agent sees what every reader of the room can read, from a DM only the
   * participants' intersection, etc.
   * Using the user's full access would let agents resurface attachments
   * the user never could have surfaced from this scope.
   */
  accessibleStreamIds?: string[]
  /**
   * Set on messages bound for an E2E stream. Caller must have
   * already verified that the target stream is E2E (the messaging handler
   * does this via `E2eStreamsRepository.isE2eStream`); when present,
   * `contentJson` / `contentMarkdown` are placeholder values and the
   * canonical payload is the ciphertext + envelope blob below.
   */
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
  /**
   * Inline-attachment ids referenced from the new content. Required to keep
   * `attachment_references` in sync with `contentJson` (INV-7) — without this,
   * an edit that adds or removes an `attachment:` link leaves the projection
   * stale and download authorization stops matching the persisted body.
   * Callers derive this from `contentJson` via
   * `collectAttachmentReferenceIds`. Fresh uploads on edit are NOT supported
   * — pass references only (`messageId !== null`); a fresh-upload id will
   * fail the validation here loudly.
   */
  attachmentIds?: string[]
  /** Same semantics as `CreateMessageParams.confirmedPrivacyWarning`. */
  confirmedPrivacyWarning?: boolean
  /** Same semantics as `CreateMessageParams.accessibleStreamIds`. */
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
  /**
   * Actor type of the reactor. Defaults to "user" for human reactions sent
   * through the HTTP API. Persona-authored reactions (the agent's
   * `react_to_message` tool) pass "persona" so the stream event, outbox
   * payload, and downstream activity/emoji handlers attribute the reaction
   * correctly instead of treating the persona id as a workspace user.
   */
  actorType?: AuthorType
}

export interface ReactionResult {
  message: Message
  /** Stream sequence of the inserted reaction event; null when the reaction was already in that state. */
  sequence: bigint | null
}

export interface RemoveReactionParams {
  workspaceId: string
  messageId: string
  streamId: string
  emoji: string
  userId: string
  /** Same semantics as `AddReactionParams.actorType`. */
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
  /** The `messages:moved` tombstone inserted into the SOURCE stream. */
  sourceTombstoneEvent: WireStreamEvent
}

const MOVE_MESSAGES_TO_THREAD_OPERATION = "messages.move_to_thread"

/**
 * A move re-sequences messages into another stream, which a partner's copy of
 * a shared channel cannot follow, so neither side of a share moves messages.
 */
async function assertNotShared(client: PoolClient, workspaceId: string, stream: Stream): Promise<void> {
  const rootStreamId = stream.rootStreamId ?? stream.id
  const shared =
    stream.originWorkspaceId !== null ||
    (await StreamConnectionRepository.listLiveForStream(client, workspaceId, rootStreamId)).length > 0
  if (shared) {
    throw new HttpError("Cannot move messages in a shared channel", { status: 403, code: "STREAM_SHARED" })
  }
}

/**
 * Cap each moved-message content excerpt embedded in a `messages:moved`
 * payload. Long messages are truncated server-side so the wire size is
 * bounded for big moves; the drill-in drawer shows a one-liner per
 * message anyway. We append `…` only when truncation actually happened
 * to avoid lying about completeness on already-short messages.
 */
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

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
      left.localeCompare(right)
    )
    return `{${entries.map(([key, entryValue]) => `${JSON.stringify(key)}:${stableStringify(entryValue)}`).join(",")}}`
  }
  return JSON.stringify(value)
}

function payloadsEqual(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  return stableStringify(left) === stableStringify(right)
}

/** Sentinel thrown when ON CONFLICT DO NOTHING suppresses a duplicate messages INSERT.
 *  Carries the existing message so the caller can return it after the txn rolls back. */
class DuplicateMessageError extends Error {
  constructor(readonly existingMessage: Message) {
    super("Duplicate clientMessageId detected via ON CONFLICT")
  }
}

/**
 * INV-E1: an E2E stream must carry a *complete* E2E payload (ciphertext +
 * envelope + e2eVersion), and a plaintext stream must carry none of them.
 * Either mismatch would persist a row that violates the encryption guarantee —
 * including a half-formed sealed row (ciphertext with no envelope is
 * undecryptable). The messaging create handler's Zod schema already requires
 * the three together; this sink backstops every other caller (scheduled-message
 * worker, public-API bot completion, future adapters) that bypasses it. Throws
 * the same error codes/copy the handler uses so the wire contract is identical
 * wherever the check fires.
 */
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

  // E2E stream: the full triple, or nothing valid. Plaintext stream: no E2E payload at all.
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

/**
 * Synchronous conversation assignment for a declared message, run inside the
 * send transaction. Implemented by the conversations feature and injected here
 * so messaging stays decoupled from conversation internals (the message just
 * carries a {@link ConversationDirective}; the assigner owns the conversation
 * row + its outbox events). Invoked only when a send declares a directive.
 */
export interface ConversationAssigner {
  /** Assigns the message to its declared conversation and returns that
   *  conversation's id — minted (a `new` post) or joined (`existing`,
   *  `threadFromMessage`, `newSubtopic`) — so the caller can surface it on the
   *  send response for an optimistic board card. */
  assignInTransaction(
    client: PoolClient,
    params: {
      workspaceId: string
      message: Message
      directive: ConversationDirective
      /** The send's stream, when the caller already holds it — a mint reads it to
       *  record the parent of a card-anchored thread, and re-reading here would
       *  add a query to every declared send. */
      stream?: Stream | null
      /** Human who initiated this explicit structural assignment. */
      initiatingUserId?: string
    }
  ): Promise<string>

  /** Attaches an UNDECLARED message so board viewers see it before the
   *  debounced extractor runs: a user's reply in a message-anchored thread is
   *  placed for good (minting when the thread has no conversation yet), anything
   *  else extraction clusters joins a cheap candidate, marked settling. Returns
   *  null when nothing suitable exists (the async pass assigns later) or the
   *  send gets no send-time placement. */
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

/**
 * Only a thread's messages are replies on its anchor. An aside is anchored the
 * same way (`parentStreamId` + `parentAnchorId`) but is private to its creator:
 * bumping the anchor's reply stats or emitting `thread:updated` for it would
 * hand the host message the aside as its thread.
 */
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

  /**
   * Emit the projection patch(es) for a thread whose reply stats just changed.
   * The thread IS the stream its replies land in, so `threadStream` carries the
   * post-mutation `replyCount` (read off `streams.reply_count` via the caller's
   * `bumpThreadReplyCount`) and the anchor it hangs under.
   *
   * Emits `thread:updated` for EVERY anchor kind (message- or event-anchored),
   * routed to the parent stream room. `includeReplyCount` (default true) carries
   * the authoritative post-mutation count on that payload; the edit path passes
   * false so it refreshes only `threadSummary` and never republishes an unlocked
   * thread-stream count a concurrent create/delete already advanced (INV-20).
   */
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

  /**
   * Same send as {@link createMessage}, but also returns the id of the
   * conversation a declared directive assigned the message to (minted for `new`,
   * joined for `existing`/`threadFromMessage`/`newSubtopic`) — `undefined` when
   * no directive was declared. The board composer surfaces it on the send
   * response so it can write an optimistic board card keyed by the real
   * conversation id (no temp-id swap), reconciled by the `conversation:*` echo.
   * `onCreated` joins the same transaction and runs only for the winning insert.
   */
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
      // Concurrent duplicate: the txn rolled back (no orphaned stream_events/outbox),
      // and we return the already-committed message from the winning transaction.
      // No conversation id — the winner already surfaced its own; the loser's
      // optimistic card would double the winner's, so leave it to the echo/refetch.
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
    // Fast path for sequential retries: return the existing message without
    // writes. No conversation id — the first send already surfaced it; a retry
    // reconciles through the echo/refetch, not a fresh optimistic card.
    if (params.clientMessageId) {
      const existing = await MessageRepository.findByClientMessageId(
        client,
        params.workspaceId,
        params.streamId,
        params.clientMessageId
      )
      if (existing) return { message: existing, created: false }
    }
    // The enclave seals its E2E reply with the message AAD bound to a
    // server-minted id, so the caller can pass that same id here to keep the
    // stored row's id and the envelope's bound id identical (INV-E*). Defaults
    // to a fresh id for every other caller.
    const msgId = params.id ?? messageId()
    const evtId = eventId()

    const stream = await StreamRepository.findById(client, params.workspaceId, params.streamId)

    // INV-E1 backstop at the write sink: an E2E stream stores only ciphertext, a
    // plaintext stream never carries an E2E envelope. The create handler checks
    // this too, but the sink covers every other caller (scheduled-message worker,
    // public-API bot completion). `findById` already LEFT JOINs `e2e_streams`, so
    // `e2eEnabled` reads off the loaded row without a second SELECT.
    assertE2eContentMatch({
      streamIsE2e: stream?.e2eEnabled === true,
      ciphertext: params.ciphertext,
      envelope: params.envelope,
      e2eVersion: params.e2eVersion,
    })

    // Rewrite slug-only mention/channel ids to authoritative actor/stream ids
    // (INV-64) before the body feeds projections, mention extraction, and the
    // outbox payload. No-op when ids are already resolved (rich-client writes).
    // When resolution changes an id, re-derive the markdown so the wire form
    // (`[@slug](user:usr_x)`) stays consistent with the JSON.
    const resolvedCreate = await resolveMentionContent(
      client,
      params.workspaceId,
      params.contentJson,
      // The author is the viewer: it scopes which users a bare slug can pick, and a
      // personal persona resolves only for its owner.
      peopleViewerForActor(params.authorType, params.authorId)
    )
    if (resolvedCreate.changed) {
      params.contentJson = resolvedCreate.contentJson
      params.contentMarkdown = deriveContentMarkdown(resolvedCreate.contentJson)
    }

    // Pin every quote/share node to a source revision + span and re-derive the
    // quote bodies from it (the server is the sole writer of a quote snippet).
    // Runs before the event, the projections and the outbox so they all read
    // the pinned body, then gives every block its id. Skipped in E2E streams:
    // the stored content is a placeholder there, with no references to pin and
    // no blocks to anchor.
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

    // Validate attachments before creating the event. Two flavors:
    // - "new" (no message, and unbound or bound to this stream, e.g. sandbox
    //   output): fresh upload, ownership anchored to this message via
    //   `attachToMessage` below.
    // - "referenced": body re-uses an attachment owned by a previous message or
    //   by another stream (a doc's inline image); ownership stays put and an
    //   `attachment_references` row records the pointer.
    // Verifying the author can read a referenced attachment closes the abuse of
    // submitting an arbitrary id to get it silently summarised on the wire.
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
        // Shareable = scanned-clean OR E2E ciphertext (unscannable, owner's own
        // bytes). Single source of truth with the download path. One widening:
        // the author's OWN still-settling reservation may bind (send-while-
        // uploading) — it renders as an inert status chip and stays
        // non-downloadable until the scan settles clean.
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
        // INV-E1 backstop, the attachment sibling of assertE2eContentMatch: a
        // sealed message binds only E2E ciphertext rows (a plaintext row would
        // surface its real filename in the E2E stream's event payload), and a
        // plaintext message never binds an E2E row (its key/filename live only
        // in a sealed payload no plaintext reader can open).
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
        // Gate on the author's read access via the same chain `getDownloadUrl`
        // honours so the two paths can never disagree. User authors use
        // membership lookups keyed by `authorId`; persona authors pass
        // `accessibleStreamIds` from `AgentAccessSpec`, which is scope-restricted
        // (NOT the invoking user's full reach) — bypassing it with a user-id check
        // would let agents resurface attachments the user couldn't surface here.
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

      // Bind fresh uploads BEFORE baking summaries into the event payload. The
      // UPDATE takes the row locks a concurrent upload-settle or processing
      // worker also takes, so re-reading unsettled rows afterwards observes
      // whichever committed first — otherwise the payload freezes "uploading"
      // or "processing" for work that already finished, and that work's status
      // event went nowhere (the row was unbound then).
      if (attachmentsToAttach.length > 0) {
        const attached = await AttachmentRepository.attachToMessage(
          client,
          params.workspaceId,
          attachmentsToAttach,
          msgId,
          params.streamId
        )
        if (attached !== attachmentsToAttach.length) {
          // A concurrent send with the same clientMessageId may have won the
          // bind: attach now runs BEFORE the message insert (whose ON CONFLICT
          // is the usual duplicate detector), so the loser surfaces here.
          // Route it to the duplicate-recovery path instead of a hard error.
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

    // Non-empty metadata only — keep payloads and projections clean of `{}`.
    // The agent-block marker is derived here from the content itself: callers
    // can't write `threa.*` (metadata-schema.ts rejects it), so attribution
    // for agent-written text can't be spoofed or omitted.
    const metadata = withDerivedMessageMetadata(params.metadata, collectAgentBlockAuthorIds(params.contentJson))

    // A message that declares an EXISTING conversation carries that id on its
    // event payload so the flat-timeline provenance chip renders membership the
    // instant the message lands (Mechanism C), instead of
    // waiting for the async conversation list. The id is known here without any
    // conversation read; the assigner below still row-locks + validates it (a
    // cross-root/stale id rolls back the whole send). `new`/thread-from-message
    // declarations are chip-less openers, so only `existing` is stamped.
    const declaredConversationId =
      params.conversation?.intent === ConversationIntents.EXISTING ? params.conversation.conversationId : undefined

    // Resolved against the citing stream's ROOT: a thread inherits its root's
    // audience (INV-62), and this payload is delivered to that whole room.
    const memoEmbeds = await resolveMemoEmbedSummaries(
      client,
      params.workspaceId,
      params.contentJson,
      stream?.rootStreamId ?? params.streamId
    )

    // Before the sequence allocation: internal sends hold no stream lock yet.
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

    // Concurrent duplicate detected: ON CONFLICT DO NOTHING suppressed our INSERT,
    // so the repository returned the existing message (different ID). Throw to
    // rollback the transaction — this prevents orphaned stream_events and outbox
    // entries that would reference our never-created msgId (INV-20).
    if (message.id !== msgId) {
      throw new DuplicateMessageError(message)
    }

    // Increment only after confirming this transaction owns the new message,
    // so concurrent duplicate losers (rolled back above) never overcount.
    messagesTotal.inc({
      workspace_id: params.workspaceId,
      stream_type: stream?.type || "unknown",
      author_type: params.authorType,
    })

    // Advance the author's read position so their own message isn't counted unread.
    // Read state is user-anchored: the born-read lands whether or not the author
    // holds a membership row (membership ≠ access ≠ read state).
    if (params.authorType === "user") {
      const inboxClearMode = await resolveInboxClearMode(client, params.workspaceId, params.authorId)
      if (inboxClearMode === "interaction") {
        // A send is engagement: it always releases an existing hold, and never
        // starts a new one (unlike a plain read, which can hold on interleaved
        // other-author messages up to this point).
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

    // First-time attachments were linked (attachToMessage) before the event
    // payload was built — see the summary re-read above. Re-referenced
    // attachments keep their owning `message_id`/`stream_id`: overwriting them
    // would orphan the original `attachment:` link.

    // Record an attachment_references row for every attachment (newly-attached
    // and re-referenced) so "is this visible to a viewer of stream X?" lookups
    // consult one index regardless of original ownership.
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

    // "In this stream" projection (INV-7): links, media, files this message
    // carries, keyed by the message's own created_at. Sealed streams are never
    // indexed — the server can't read their content.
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

    // Validate and record cross-stream share references in contentJson, inside
    // the transaction so the shared_messages access-projection commits atomically
    // with the event + projection (INV-7).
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

    // Stream activity for sidebar updates. sequence/messageOrdinal are absolute
    // stream facts: clients derive unread as latestOrdinal - lastReadOrdinal
    // rather than incrementing, so replayed/duplicated events converge. Exact
    // under concurrency because the sequence allocator's row lock serializes
    // message inserts per stream until commit.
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

    // A declared message assigns its conversation synchronously, in this same
    // transaction (so the board sees it the instant the send returns and the
    // async extractor leaves it locked). The assigner is injected to keep
    // messaging decoupled from conversation internals; fail loud (INV-11) if a
    // directive arrives without one wired rather than silently dropping it. Its
    // returned id rides the send response for an optimistic board card.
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
      // Undeclared: attach now so the board isn't blind to the message until
      // the debounced extractor runs. A clustered guess is marked settling and
      // the extractor still decides — `conversation_intent` stays NULL, so the
      // pass evaluates the message and re-files it when it disagrees.
      // The attach is an optimization; the send is the contract. A savepoint
      // (`withTransaction` on the client) so a failure rolls back only the
      // attach's writes — a bare try/catch would commit them half-done — and
      // the send completes exactly as if no candidate existed.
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
          // INV-E1: no sealed-edit path exists yet, so editing in an E2E stream would
          // overwrite the sealed projection with plaintext and broadcast it. Refuse
          // until a ciphertext edit payload exists (the frontend also hides Edit here).
          if (await E2eStreamsRepository.isE2eStream(client, params.workspaceId, params.streamId)) {
            throw new HttpError("Cannot edit a message in an end-to-end-encrypted stream", {
              status: 400,
              code: "E2E_STREAM_EDIT_UNSUPPORTED",
            })
          }

          // Returns null if the message was concurrently deleted — prevents phantom edits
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

          // No-op: content hasn't meaningfully changed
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

          // Resolve slug-only mention/channel ids before the edited body feeds the
          // event payload, projection, and outbox (INV-64). When resolution changes
          // an id, re-derive the markdown so the stored wire form matches the JSON.
          const resolvedEdit = await resolveMentionContent(
            client,
            params.workspaceId,
            params.contentJson,
            // The actor is the viewer, as on create.
            peopleViewerForActor(actorType, params.actorId)
          )
          if (resolvedEdit.changed) {
            params.contentJson = resolvedEdit.contentJson
            params.contentMarkdown = deriveContentMarkdown(resolvedEdit.contentJson)
          }

          // Same pinning pass as the create path, before the version snapshot so
          // the snapshot and the event agree. E2E streams reject edits above.
          // `previousContentJson` marks which unpinned quotes were already there:
          // one whose snippet no longer matches the (since-edited) source must not
          // block the author from editing their own message.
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
            // Re-validate share nodes: edits that add, remove, or swap share
            // references rewrite the shared_messages row set so
            // hydration/authorization reflects the new content. Without this, an
            // author could edit in a sharedMessage pointing at an arbitrary id and
            // leak its content past the create-time check.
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

            // Refresh `attachment_references` projection to match the new
            // contentJson (INV-7). Without this, an edit that adds or removes an
            // `attachment:` link leaves stale rows behind and download
            // authorization stops matching the persisted body. Reference-only —
            // fresh uploads aren't supported on edit (a zero-`messageId`
            // attachment id will fail the access validation here loudly).
            // Full delete-then-insert per edit; the projection is small and this
            // lets the helper share its access-check semantics with the create
            // path verbatim.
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

            // Rebuild the "In this stream" projection from the edited body. The
            // landmark keeps the message's ORIGINAL created_at — an edit must not
            // move it in the feed.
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
              // No count change on edit — refresh only the thread summary; omit
              // replyCount so a stale unlocked read can't clobber a concurrent
              // create/delete's authoritative count (INV-20).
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

  /**
   * Validate edit-time inline attachment references against the same gate
   * `_createMessageTxn` step 1 runs (workspace + safety + access). Only the
   * "reference" branch is supported on edit — fresh uploads (`messageId ===
   * null`) throw, since an existing message can't claim ownership of a fresh
   * upload (that's a create-time operation). Returns the validated id list,
   * which the caller passes straight into the `attachment_references` insert.
   *
   * Mirrors the create-step-1 access split:
   * - `accessibleStreamIds` set (persona path) → set-membership against the
   *   agent's `AgentAccessSpec` reach, plus reference-projection fallback.
   * - Otherwise (user path) → `checkStreamAccess(... actorId)` plus
   *   `isAttachmentReadableViaShareOrReference` for share-grant fallback.
   */
  /**
   * Read gate for a reference's source stream, mirroring the split
   * `ShareService` uses: an agent's precomputed reach when the caller passed
   * one (personas hold no `stream_members` rows), the actor's own access
   * otherwise. Thread sources resolve through their root inside
   * `checkStreamAccess` (INV-62).
   */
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
      // The message's own files stay while still settling: keeping them grants
      // nobody new access.
      if (a.messageId === params.messageId && a.e2eOnly !== true) {
        validated.push(a.id)
        continue
      }
      // Shareable = scanned-clean OR E2E ciphertext (unscannable, owner's own
      // bytes). Single source of truth with the download path.
      if (!isAttachmentSafeForSharing(a.safetyStatus)) {
        throw invalidAttachmentIds("must be malware-scan clean or E2E-encrypted")
      }
      // INV-E1 backstop, mirroring the create path: only sealed messages may
      // bind E2E rows, and edits are plaintext-only (E2E edits are blocked
      // upstream), so an e2eOnly reference here is always wrong — it would
      // render as an undecryptable placeholder chip.
      if (a.e2eOnly === true) {
        throw invalidAttachmentIds("an E2E attachment can only be bound to a sealed message")
      }
      if (a.messageId === null && a.streamId === null) {
        // Fresh uploads aren't supported on edit — they'd need `attachToMessage`
        // claiming the row, which would orphan any other message that already
        // points at it (none today, but the invariant is worth preserving).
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

          // Stream row lock before the sequence allocator's, as on send.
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

      // insert is idempotent (DO NOTHING on conflict),
      // so we can call it unconditionally for both the actor and the target
      // message's author without a precheck round-trip.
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

      // Before either stream's sequence allocation, the order sends take.
      await adjustStreamMessageCount(client, params.workspaceId, destinationThread.id, uniqueMessageIds.length)
      await adjustStreamMessageCount(client, params.workspaceId, params.sourceStreamId, -uniqueMessageIds.length)

      // Every movable event is a broadcast timeline type (message_created /
      // agent_session:*), so each gets a fresh (sequence, broadcastSequence)
      // pair at the destination — the destination chain stays dense (INV-61).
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

      // The slots these events occupied in the SOURCE stream's broadcast
      // chain are vacated by the move. Declare them on the source tombstone
      // so clients can tell "moved away" apart from "missed" (INV-61).
      // movableEvents is already in ascending source-sequence order, and
      // broadcast order matches global order, so no re-sort is needed.
      const vacatedBroadcastSequences = movableEvents
        .map((entry) => entry.event.broadcastSequence)
        .filter((value): value is bigint => value !== null)
        .map((value) => value.toString())

      // Pre-generate the destination tombstone's event ID so it can be
      // stamped onto each relocated `message_created` payload via
      // `movedFrom.moveTombstoneId`. The destination side relies on the
      // per-message origin badge + a context-menu drill-in (rather than an
      // inline tombstone row) — that drill-in needs to look up the
      // tombstone in IDB by ID, so the message has to know which one.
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

      // Sparse-read follow-through, run AFTER
      // the events are relocated so the destination sequences are readable:
      //  - rehome every member's overlay rows for the moved messages to the
      //    destination (stream_id/event_id/sequence refreshed), and
      //  - A3: repoint any SOURCE membership whose watermark was one of the moved
      //    events to the nearest surviving prior source event — otherwise it counts
      //    unread against a foreign thread-space sequence (survives reload).
      await SparseReadRepository.rehomeReads(client, {
        workspaceId: params.workspaceId,
        sourceStreamId: params.sourceStreamId,
        destinationStreamId: destinationThread.id,
        messageIds: uniqueMessageIds,
      })
      // A3: repoint any read-state row whose watermark was a moved event.
      await ReadStateRepository.repointForMovedEvents(
        client,
        params.workspaceId,
        params.sourceStreamId,
        movableEvents.map((entry) => ({ eventId: entry.event.id, sequence: entry.event.sequence }))
      )

      // Thread re-pointing: the target message just became a thread, so any reply
      // draft composed against it (scope `thread:{targetMessageId}`) follows the
      // message into the new thread stream (`stream:{destinationThread.id}`).
      // Drafts are private per author but a shared target can hold several
      // authors' reply drafts, so this re-scopes every owner's draft and emits
      // one user-scoped `draft:upserted` each — in this same transaction so the
      // re-point and the move commit together (INV-4/7).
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

      // The moved messages' context rows follow them into the destination
      // thread; the thread inherits the source's root, so the tree-scoped feed
      // is unchanged while the stream-scoped one now attributes them correctly.
      await StreamContextRepository.reparentMessages(
        client,
        params.workspaceId,
        updates.map((update) => ({ messageId: update.messageId, sequence: update.sequence })),
        destinationThread.id,
        destinationThread.rootStreamId ?? rootStreamId
      )

      // A move that MINTS the thread is a thread-creation site too: the same
      // landmark `createThreadOn` writes on the parent, anchored at the target
      // message (which stays in the source stream).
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

      // Snapshot the post-move reply count + thread summary so we can ship them
      // inside `messages:moved` itself. Without this, source clients depend on
      // the sibling `thread:updated` event arriving before the card is
      // rendered — and any delay there produces a visible regression where the
      // new thread doesn't appear until the next bootstrap. The count lives on
      // the destination thread row (the target message's anchor).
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

      // Insert "messages:moved" tombstones in BOTH streams so each side of
      // the move keeps a visible trace. Each row collapses in the timeline
      // to "Actor moved N messages" and opens a drill-in drawer with the
      // per-message list. Same payload shape on both sides; the renderer
      // infers role from `event.streamId === sourceStreamId` (outbound)
      // vs `=== destinationStreamId` (inbound).
      // Sort by sequence so the drill-in drawer shows messages in the
      // chronological order they were originally sent — not the order the
      // user happened to tick checkboxes in. Sequences come from the source
      // stream's monotonic counter, so ascending sort = oldest first.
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
      // Locks the source's sequence row; keep it after the destination's allocation
      // above, the order every move takes both rows in.
      await StreamEventRepository.removeFromMessageOrdinal(
        client,
        params.workspaceId,
        params.sourceStreamId,
        sourceEvents.length
      )
      // Pin both tombstones AND the per-message `movedFrom.movedAt` to the
      // same `movedAt` value so the badge tooltip and the tombstone summary
      // line render identical timestamps for the same move (otherwise app
      // clock vs DB NOW() can drift visibly under slow transactions).
      // Only the source side carries `vacatedBroadcastSequences` — the
      // destination gained dense fresh slots and has nothing to account for.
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

      // Order the wire events that will be applied to the destination
      // stream's IDB cache. The destination tombstone slots in by sequence
      // alongside the relocated messages (it always sorts last since its
      // sequence was allocated after the moves).
      const orderedDestinationEvents = [...movedEvents, ...movedAgentSessionEvents, destinationTombstone].sort(
        (a, b) => {
          if (a.sequence < b.sequence) return -1
          if (a.sequence > b.sequence) return 1
          return a.id.localeCompare(b.id)
        }
      )

      // Stored message payloads snapshot their memo summaries at send time; the
      // destination bulkPut would repaint a memo:updated patch backwards with
      // that snapshot. Re-resolve against the destination root at move time —
      // the same room-uniform shape as the share hydration below. Must run
      // BEFORE serializeBigInt, which deep-copies the payloads.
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
      // `removedEventIds` is what the SOURCE stream cache must drop — only
      // the relocated rows, not the source tombstone (which we want to
      // keep visible there).
      const removedEventIds = [...movedEvents, ...movedAgentSessionEvents].map((event) => event.id)
      const serializedSourceTombstone = serializeBigInt(sourceTombstone) as unknown as WireStreamEvent

      // A1 (sparse-read design): the move dropped the source's true message count.
      // Ship the post-move source ordinal so the client SETs `latestOrdinals` down
      // (no applier corrects it downward otherwise → sticky phantom unread).
      const sourceMessageCounts = await StreamEventRepository.countMessagesByStreamBatch(client, params.workspaceId, [
        params.sourceStreamId,
      ])
      const sourceMessageOrdinal = sourceMessageCounts.get(params.sourceStreamId) ?? 0

      // B3: hydrate the moved messages' share refs room-uniform for the
      // destination thread. Pointer cards in the moved messages would skeleton
      // in the destination panel otherwise — the cross-stream sources are not
      // in the destination's local event cache and this path has no D-Fallback.
      // Where the grant doesn't reach the destination room, entries resolve
      // `private` (room-uniform is conservative — never a leak).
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
      // Mirror the message-move guard so validate doesn't hand out
      // leases the move endpoint will reject — keeps the two-step contract
      // honest about what's actually movable.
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
            // Reacting is engagement: a provisional conversation placement the
            // reader just acknowledged stops being provisional (same transaction,
            // INV-4/7).
            await settleMessagesOnEngagement(client, params.workspaceId, [params.messageId])

            // Interaction mode: reacting clears the hold (no read advance — the
            // stream can stay in the Inbox if it's still unread). `streamId` here
            // is the locked row's stream (the retry loop above guarantees
            // existing.streamId === streamId).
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

  /**
   * Grant the shares a scheduled send went out without. Re-records every
   * reference the message carries with the author's consent, so readers of
   * its current stream can open the sources. No-op when nothing is unshared.
   */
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

  /**
   * Fetch events surrounding a target. Accepts either an event ID or a message ID
   * (search results return message IDs, not event IDs).
   */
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

  /**
   * Fetch events surrounding the message nearest a calendar instant
   * (jump-to-date): the first at or after it, else the last before it.
   * `anchorMessageId` is the message the client scrolls to — null only when
   * the stream has no messages, with an empty window.
   */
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

  /**
   * Find non-deleted messages matching a metadata filter (AND-containment),
   * scoped to the caller's accessible streams. See {@link MessageRepository.findByMetadata}.
   */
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

  /**
   * Memo-embed summaries for the edited messages in a bootstrap window, keyed by
   * message id — one batch for the whole window (INV-56), and nothing at all when
   * no message in it was edited.
   */
  private async refreshMemoEmbeds(
    messagesMap: Map<string, Message>,
    messageIdsWithKey: Set<string>,
    sourceStreamByMessage: ReadonlyMap<string, string>,
    scope: { workspaceId: string } & ({ streamId: string } | { streamIds: string[] })
  ): Promise<Map<string, MemoEmbedSummary[]>> {
    const refreshed = new Map<string, MemoEmbedSummary[]>()

    // Every citing message is re-resolved against the predicate AS OF THIS
    // read, never trusted from its stored payload. The stored summary is a
    // snapshot of a past access decision: serving it after the memo's source
    // went private would be a fresh delivery of withheld content, not
    // tolerable staleness. Who gets the key set:
    // - edited: always, even empty — an edit that dropped the last reference
    //   must clear the stale card, and the stored payload predates the edit.
    // - citing with a stored key: always, even empty — empty RETRACTS a
    //   summary the room may no longer see.
    // - citing without a key: only when something resolves — the created
    //   payload omits the key when empty, and there is nothing to retract.
    const edited = [...messagesMap.values()].filter((m) => m.editedAt && !m.deletedAt)
    const citing = [...messagesMap.values()]
      .filter((m) => !m.editedAt && !m.deletedAt)
      .map((m) => [m.id, collectMemoEmbedIds(m.contentJson)] as const)
      .filter(([, ids]) => ids.length > 0)
    if (edited.length === 0 && citing.length === 0) return refreshed

    const byMessage = new Map([...edited.map((m) => [m.id, collectMemoEmbedIds(m.contentJson)] as const), ...citing])
    const editedIds = new Set(edited.map((m) => m.id))
    // The citing stream is the creation EVENT's, never the message projection's
    // (a move rewrites that). The scope is what the caller authorized, so an
    // event from outside it is a caller bug, not something to resolve.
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

  /**
   * Event payloads snapshot attachment state at send time, and processing and
   * upload settling finish later without writing a stream event. The socket
   * patch only reaches clients connected at that moment, so every read that
   * serves stored events overlays current state from the attachments
   * projection. The returned function answers undefined when nothing changed.
   */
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
            // Settled fields are removed, not overwritten: absence means "safe, render normally".
            const { safetyStatus: _staleSafety, uploadStatus: _staleUpload, ...rest } = next
            next = { ...rest, ...(safetyStatus && { safetyStatus }), ...(uploadStatus && { uploadStatus }) }
          }
        }
        return next
      })
      return refreshed?.some((a, i) => a !== attachments![i]) ? refreshed : undefined
    }
  }

  /** Stored events with current attachment state: the overlay for reads that enrich nothing else. */
  async refreshAttachmentState(workspaceId: string, events: StreamEvent[]): Promise<StreamEvent[]> {
    const refresh = await this.loadAttachmentRefresh(
      events.filter((e) => e.eventType === "message_created"),
      workspaceId
    )
    return events.map((event) => {
      if (event.eventType !== "message_created") return event
      const payload = event.payload as MessageCreatedPayload
      const attachments = refresh(payload.attachments)
      return attachments ? { ...event, payload: { ...payload, attachments } } : event
    })
  }

  /**
   * Enrich bootstrap events with projection state for display.
   *
   * Filters out operational events (message_edited, message_deleted) that are
   * redundant after enrichment, then injects editedAt/deletedAt/contentJson/contentMarkdown
   * from the messages projection, threadId/replyCount from the thread data map,
   * and threadSummary (latest-reply preview + participants) into each
   * message_created event's payload.
   */
  async enrichBootstrapEvents(
    events: StreamEvent[],
    threadDataMap: Map<string, { threadId: string; replyCount: number }>,
    threadSummaryMap: Map<string, ThreadSummary>,
    scope: { workspaceId: string } & ({ streamId: string } | { streamIds: string[] })
  ): Promise<StreamEvent[]> {
    const messageCreatedEvents = events.filter((e) => e.eventType === "message_created")
    const messageIds = messageCreatedEvents.map((e) => (e.payload as MessageCreatedPayload).messageId)

    // Reactions live on the messages projection (not in events), so we must always
    // fetch when message_created events exist — the extra query is the cost of
    // real-time reaction enrichment on bootstrap.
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

    // Stored payloads snapshot a PAST access decision and a past memo state:
    // an edit can change what the body cites, the memo's source can go private
    // after the citation (serving the old summary then would be a fresh
    // delivery of withheld content), a retitle can land between the create and
    // this read, and a pre-summaries row has no key at all. Every citing
    // message is therefore re-resolved here in one batch, against the same
    // root the write path used; the stored key only decides whether an empty
    // resolution must be pushed to retract.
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
        // Threadable card events (delegation:created, call_started) anchor by
        // their event id — inject the same thread projection so a fresh-load
        // card renders its thread affordance without a second fetch.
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
          enrichments.deletedAt = message.deletedAt.toISOString()
        } else if (message?.editedAt) {
          enrichments.editedAt = message.editedAt.toISOString()
          enrichments.contentJson = message.contentJson
          enrichments.contentMarkdown = message.contentMarkdown
        }
        // Edited entries may be empty (an edit that dropped the last reference
        // must clear the create-time card); legacy entries are only ever
        // non-empty. Deleted messages never enter the map.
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
