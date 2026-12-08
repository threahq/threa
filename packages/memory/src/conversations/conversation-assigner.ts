import type { PoolClient } from "pg"
import { sql } from "@threahq/backend-common"
import { ConversationRepository } from "./repository"
import { RecordStreamRepository, type RecordMessage } from "@threahq/record"
import { emitAssignmentEvents } from "./assignment-events"
import { resolveEventAnchoredParentConversationId } from "./parent-conversation"
import { conversationId } from "@threahq/backend-common"
import {
  ConversationIntents,
  ConversationStatuses,
  StreamTypes,
  type AuthorType,
  type ConversationDirective,
} from "@threahq/types"
import { HttpError } from "@threahq/backend-common"
import { MessageConversationStateRepository } from "./settling-repository"
import { undeclaredSendPlacement, type PlacementStream } from "./extraction-eligibility"
import { assignThreadReply, lockThreadPlacement } from "./deterministic-assignment"
import type { MemoryHost } from "../host"

type AssignerHost = Pick<MemoryHost, "access" | "streams" | "context">

/**
 * How far back a root-stream send looks for a conversation to provisionally
 * join. Past it the stream has gone quiet and the new message is likelier to
 * open a topic than continue one — no attach, and the extractor decides.
 */
export const PROVISIONAL_ATTACH_WINDOW_MINUTES = 30

/**
 * Assigns a message that DECLARED its conversation at send time, synchronously,
 * in the send's transaction (so the board reflects it the instant the send
 * returns and the async extractor leaves it locked — the message row carries
 * `conversation_intent`). Injected into the messaging `EventService` so messaging
 * stays decoupled from conversation internals.
 *
 *  - `new`: mint a fresh conversation in the message's stream, seeded with it.
 *    An authored post is a new topic boundary even inside a scratchpad, so this
 *    always creates rather than joining the stream's existing conversation.
 *  - `existing`: attach the message to the named conversation. A conversation is
 *    confined to ONE root stream, so the target must share
 *    the message's effective root — a reply may join it from the root or any of
 *    its threads, never across roots. A stale/foreign/cross-root id is rejected
 *    (400) rather than silently mis-assigned.
 *  - `threadFromMessage`: a board reply to a lone post that just became a thread.
 *    Keep ONE conversation — attach the reply (now in the thread stream) to the
 *    SAME source conversation as a cross-stream member (root opener + thread
 *    reply, one root). Stable conversation id, no card swap. Falls back to a
 *    fresh mint only when the source can't be verified, so the reply is never
 *    orphaned.
 *  - `newSubtopic`: the declared branch gesture from the board — a fresh thread
 *    was opened under a member message and this is its first reply. Mint a child
 *    conversation anchored to the message's (thread) stream, or attach to the one
 *    already anchored there when two users branch the same message concurrently
 *    (INV-20). The branch relationship is derivable from the graph (the thread's
 *    parentMessageId ∈ the parent conversation), so no parent id is written.
 */
export const createConversationAssigner = (host: AssignerHost) => ({
  async assignInTransaction(
    client: PoolClient,
    {
      workspaceId,
      message,
      directive,
      stream,
      initiatingUserId,
    }: {
      workspaceId: string
      message: RecordMessage
      directive: ConversationDirective
      stream?: PlacementStream | null
      initiatingUserId?: string
    }
  ): Promise<string> {
    if (directive.intent === ConversationIntents.THREAD_FROM_MESSAGE) {
      const sourceId = await attachThreadReplyToSource(
        host,
        client,
        workspaceId,
        message,
        directive.sourceConversationId,
        initiatingUserId
      )
      if (sourceId) return sourceId
      return mintConversationForMessage(host, client, workspaceId, message, stream, undefined, initiatingUserId)
    }

    if (directive.intent === ConversationIntents.NEW_SUBTOPIC) {
      return mintOrAttachSubtopicConversation(host, client, workspaceId, message, stream, initiatingUserId)
    }

    if (directive.intent === ConversationIntents.NEW) {
      // Honor a client-minted id when the sender supplied one (a board post that
      // slotted its card optimistically keyed by this id — INV-20 idempotency
      // rides the upstream `clientMessageId` dedup, which skips this assigner on a
      // retry, so the id inserts exactly once). Omitted → mint server-side.
      return mintConversationForMessage(
        host,
        client,
        workspaceId,
        message,
        stream,
        directive.conversationId,
        initiatingUserId
      )
    }

    // `existing`. Workspace-scoped + row-locked (INV-8, INV-20): a stale/foreign
    // id resolves to null (rejected below) and a concurrent resolve/delete
    // serializes behind this attach instead of racing it.
    const target = await ConversationRepository.findByIdForUpdate(client, workspaceId, directive.conversationId)
    if (!target) {
      throw new HttpError("Conversation not found", { status: 400, code: "CONVERSATION_NOT_FOUND" })
    }
    // One-root invariant: the target conversation's effective root must equal the
    // message's. Same stream (the common case) trivially passes; a cross-stream
    // attach from the root or one of its threads passes; a cross-root attach is
    // rejected.
    if (target.streamId !== message.streamId) {
      const [targetRoot, messageRoot] = await Promise.all([
        effectiveRootId(client, workspaceId, target.streamId),
        effectiveRootId(client, workspaceId, message.streamId),
      ])
      if (targetRoot !== messageRoot) {
        throw new HttpError("Conversation is in a different root stream", {
          status: 400,
          code: "CONVERSATION_NOT_IN_ROOT",
        })
      }
    }
    await ConversationRepository.addPrimaryMessage(client, workspaceId, target.id, message.id, message.authorId)
    // Attaching a message to a stalled/resolved conversation revives it — it has activity again.
    await ConversationRepository.reactivateIfInactive(client, workspaceId, target.id)
    await ConversationRepository.bumpActivityForIds(client, workspaceId, [target.id])
    await emitAssignmentEvents(client, {
      workspaceId,
      message,
      conversationId: target.id,
      created: false,
      reason: "declared",
      initiatingUserId,
    })
    return target.id
  },

  async attachUndeclaredInTransaction(
    client: PoolClient,
    {
      workspaceId,
      message,
      stream,
      authorType,
      now,
    }: {
      workspaceId: string
      message: RecordMessage
      stream: PlacementStream | null
      authorType: AuthorType
      now: Date
    }
  ): Promise<string | null> {
    if (!stream) return null
    const placement = await undeclaredSendPlacement(client, host.streams, { workspaceId, stream, authorType })
    if (placement === "thread") {
      // The reply's row was inserted in this transaction, so no one else can hold it ahead of these locks.
      await lockThreadPlacement(client, workspaceId, stream)
      return (await assignThreadReply(client, { workspaceId, message, thread: stream, context: host.context })).id
    }
    if (placement !== "clustered") return null

    const candidate = await findProvisionalCandidate(client, workspaceId, stream, now)
    if (!candidate) return null

    // Same lock order as the declared `existing` path (INV-20): the candidate
    // row is locked before any membership write.
    const target = await ConversationRepository.findByIdForUpdate(client, workspaceId, candidate.id)
    if (!target || target.status !== ConversationStatuses.ACTIVE) return null

    await ConversationRepository.addPrimaryMessage(client, workspaceId, target.id, message.id, message.authorId)
    // Before the events: the payload's `settlingMessageIds` is read back from
    // this row.
    await MessageConversationStateRepository.insertSettling(client, {
      messageId: message.id,
      workspaceId,
      streamId: message.streamId,
      conversationId: target.id,
    })
    await ConversationRepository.bumpActivityForIds(client, workspaceId, [target.id])
    await emitAssignmentEvents(client, {
      workspaceId,
      message,
      conversationId: target.id,
      created: false,
      reason: "provisional",
      settling: true,
    })
    return target.id
  },
})

/**
 * The guess a send can make without an LLM: a root message continues the
 * stream's most recent conversation, but only while that conversation is still
 * warm. A card-anchored thread gets no guess. Never mints — no candidate means
 * the extractor assigns later.
 */
async function findProvisionalCandidate(
  client: PoolClient,
  workspaceId: string,
  stream: PlacementStream,
  now: Date
): Promise<{ id: string } | null> {
  if (stream.type === StreamTypes.THREAD) return null
  const activeSince = new Date(now.getTime() - PROVISIONAL_ATTACH_WINDOW_MINUTES * 60_000)
  return ConversationRepository.findLatestActiveByStream(client, workspaceId, stream.id, activeSince)
}

/** Mint a fresh conversation in the message's stream, seeded with the message.
 *  Returns the id — the client-minted `preferredId` when supplied (a board post
 *  that already slotted its optimistic card by it), else a fresh server id. */
async function mintConversationForMessage(
  host: AssignerHost,
  client: PoolClient,
  workspaceId: string,
  message: RecordMessage,
  sendStream: PlacementStream | null | undefined,
  preferredId?: string,
  initiatingUserId?: string
): Promise<string> {
  const newId = preferredId ?? conversationId()
  // A mint inside a card-anchored thread (a subagent's) records the conversation
  // it branches from — the graph cannot derive that one. The send already holds
  // the stream; only a caller that passed none pays for the PK read.
  const stream =
    sendStream !== undefined ? sendStream : await RecordStreamRepository.findById(client, workspaceId, message.streamId)
  await ConversationRepository.insert(client, {
    id: newId,
    streamId: message.streamId,
    workspaceId,
    confidence: 1,
    status: ConversationStatuses.ACTIVE,
    parentConversationId: await resolveEventAnchoredParentConversationId(client, host.context, stream),
  })
  await ConversationRepository.addPrimaryMessage(client, workspaceId, newId, message.id, message.authorId)
  await ConversationRepository.bumpActivityForIds(client, workspaceId, [newId])
  await emitAssignmentEvents(client, {
    workspaceId,
    message,
    conversationId: newId,
    created: true,
    reason: "declared",
    initiatingUserId,
  })
  return newId
}

/**
 * `newSubtopic` (board branch gesture): mint a child conversation anchored to the
 * message's thread stream, or attach to the one already anchored there. Lock the
 * thread stream row first (mirrors the agent-reply mint's stream lock, INV-20) so
 * two users branching the same parent message — both landing in the one thread
 * `insertThreadOrFind` returned — don't both mint: the loser waits on the lock and
 * then sees the winner's conversation via `findActiveByStream`. No reactivate: a
 * resolved conversation on the thread is left as-is and a fresh active one minted.
 */
async function mintOrAttachSubtopicConversation(
  host: AssignerHost,
  client: PoolClient,
  workspaceId: string,
  message: RecordMessage,
  stream: PlacementStream | null | undefined,
  initiatingUserId?: string
): Promise<string> {
  await client.query(
    sql`SELECT id FROM streams WHERE id = ${message.streamId} AND workspace_id = ${workspaceId} FOR UPDATE`
  )
  const active = (await ConversationRepository.findActiveByStream(client, workspaceId, message.streamId))[0]
  if (!active) {
    return mintConversationForMessage(host, client, workspaceId, message, stream, undefined, initiatingUserId)
  }
  await ConversationRepository.addPrimaryMessage(client, workspaceId, active.id, message.id, message.authorId)
  await ConversationRepository.bumpActivityForIds(client, workspaceId, [active.id])
  await emitAssignmentEvents(client, {
    workspaceId,
    message,
    conversationId: active.id,
    created: false,
    reason: "declared",
    initiatingUserId,
  })
  return active.id
}

/**
 * Convert-to-thread, corrected: attach the board reply
 * (now in the thread stream) to its SOURCE conversation as a cross-stream member
 * rather than minting a new conversation and retiring the source. Keeps one
 * conversation spanning the root + thread (one root), so the board card renders
 * in place with no swap.
 *
 * The reply's stream must be a thread whose parent message belongs to the source
 * conversation, the source must be anchored at that parent stream (the root), and
 * the actor must be able to reach it (INV-62). Any mismatch
 * (foreign/non-member/no-access/race) returns null so the caller mints a fresh
 * conversation instead — the reply is never left without a primary. On success
 * returns the source conversation's id.
 */
async function attachThreadReplyToSource(
  host: AssignerHost,
  client: PoolClient,
  workspaceId: string,
  message: RecordMessage,
  sourceConversationId: string,
  initiatingUserId?: string
): Promise<string | null> {
  const thread = await RecordStreamRepository.findById(client, workspaceId, message.streamId)
  const source = await ConversationRepository.findByIdForUpdate(client, workspaceId, sourceConversationId)
  const anchorMessageId = thread?.parentAnchorId?.startsWith("msg_") ? thread.parentAnchorId : null
  if (
    !thread?.parentStreamId ||
    !anchorMessageId ||
    !source ||
    source.streamId !== thread.parentStreamId ||
    !source.messageIds.includes(anchorMessageId) ||
    !(await host.access.checkStreamAccess(client, source.streamId, workspaceId, message.authorId))
  ) {
    return null
  }
  await ConversationRepository.addPrimaryMessage(client, workspaceId, source.id, message.id, message.authorId)
  await ConversationRepository.reactivateIfInactive(client, workspaceId, source.id)
  await ConversationRepository.bumpActivityForIds(client, workspaceId, [source.id])
  await emitAssignmentEvents(client, {
    workspaceId,
    message,
    conversationId: source.id,
    created: false,
    reason: "declared",
    initiatingUserId,
  })
  return source.id
}

/**
 * The stream's effective access root: a top-level stream is its own root, a
 * thread defers to `root_stream_id` (INV-62). Falls back
 * to the stream's own id when the row is missing (FK-less schema, INV-1).
 * Shared with the reassign path (`ConversationService.reassignMessage`), whose
 * one-root rule must match the assigner's `existing` directive exactly.
 */
export async function effectiveRootId(client: PoolClient, workspaceId: string, streamId: string): Promise<string> {
  const stream = await RecordStreamRepository.findById(client, workspaceId, streamId)
  return stream?.rootStreamId ?? streamId
}
