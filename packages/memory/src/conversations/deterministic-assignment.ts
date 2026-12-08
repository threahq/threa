import type { PoolClient } from "pg"
import { sql } from "@threahq/backend-common"
import { ConversationRepository, type Conversation } from "./repository"
import type { RecordMessage } from "@threahq/record"
import type { ContextEnrichment } from "../host"
import type { PlacementStream } from "./extraction-eligibility"
import { emitAssignmentEvents } from "./assignment-events"
import { resolveEventAnchoredParentConversationId } from "./parent-conversation"
import { emitThreadMoves, moveThreadsWithAnchors } from "./thread-follows-anchor"
import { conversationId } from "@threahq/backend-common"
import { ConversationStatuses } from "@threahq/types"

/**
 * Places a message without the extractor: into the conversation `findExisting`
 * picks, else a fresh one in the message's stream. The placement is final — no
 * settling row. The caller holds the message's row lock and the lock its kind of
 * placement serializes on, so two of that kind can't both mint (INV-20): the
 * stream row for an agent reply, `lockThreadPlacement` for a thread reply. The
 * message's own threads follow it there.
 */
export async function assignWithoutExtraction(
  client: PoolClient,
  params: {
    workspaceId: string
    message: RecordMessage
    stream: PlacementStream
    context: Pick<ContextEnrichment, "cardAnchorParentConversationId">
    reason: string
    findExisting: () => Promise<Conversation | null | undefined>
  }
): Promise<Conversation> {
  const { workspaceId, message, stream, context, reason, findExisting } = params
  const existing = await findExisting()
  const conversation =
    existing ??
    (await ConversationRepository.insert(client, {
      id: conversationId(),
      streamId: stream.id,
      workspaceId,
      confidence: 1,
      status: ConversationStatuses.ACTIVE,
      parentConversationId: await resolveEventAnchoredParentConversationId(client, context, stream),
      lastActivityAt: message.createdAt,
    }))

  await ConversationRepository.addPrimaryMessage(client, workspaceId, conversation.id, message.id, message.authorId)
  await ConversationRepository.reactivateIfInactive(client, workspaceId, conversation.id)
  const threadMoves = await moveThreadsWithAnchors(client, workspaceId, new Map([[message.id, conversation.id]]))
  await ConversationRepository.advanceActivityToPlacedMessages(client, workspaceId, [
    { conversationId: conversation.id, messageId: message.id },
    ...threadMoves.map((move) => ({ conversationId: move.toConversationId, messageId: move.messageId })),
  ])

  const assigned = await emitAssignmentEvents(client, {
    workspaceId,
    message,
    conversationId: conversation.id,
    created: !existing,
    reason,
  })
  await emitThreadMoves(client, workspaceId, threadMoves)
  return assigned
}

/**
 * Takes the locks a user reply's placement in `thread` needs, before the reply's
 * own row: a per-thread advisory lock, so two user replies can't both mint the
 * thread's conversation, then the anchor row, share-locked, so a pass moving the
 * anchor commits before the reply reads its placement. An agent reply locks the
 * thread's stream row instead, so it isn't serialized against a user reply by
 * this lock. No stream row is locked here: message
 * writers lock a thread's row after its replies (memory ingest) or before them
 * (Threa), and a move locks an anchor before re-parenting its thread, so any
 * stream lock here closes a cycle with one of them. False when the anchor is gone.
 */
export async function lockThreadPlacement(client: PoolClient, workspaceId: string, thread: PlacementStream) {
  await client.query(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`thread-placement:${thread.id}`}, 0))`)
  const anchor = await client.query(
    sql`SELECT id FROM messages WHERE id = ${thread.parentAnchorId!} AND workspace_id = ${workspaceId} FOR SHARE`
  )
  return anchor.rows.length > 0
}

/**
 * A reply in a message-anchored thread joins its anchor's conversation. Until
 * the anchor has one, the thread holds its own, which the anchor's placement
 * later folds into the anchor's (`moveThreadsWithAnchors`). The caller holds
 * `lockThreadPlacement` for the thread.
 */
export async function assignThreadReply(
  client: PoolClient,
  params: {
    workspaceId: string
    message: RecordMessage
    thread: PlacementStream
    context: Pick<ContextEnrichment, "cardAnchorParentConversationId">
  }
): Promise<Conversation> {
  const { workspaceId, message, thread, context } = params
  const anchorId = thread.parentAnchorId!
  return assignWithoutExtraction(client, {
    workspaceId,
    message,
    stream: thread,
    context,
    reason: "thread_reply",
    findExisting: async () => {
      const anchors = await ConversationRepository.findPrimaryByMessageId(client, workspaceId, anchorId)
      if (anchors) return anchors
      const held = (await ConversationRepository.findByStream(client, workspaceId, thread.id)).filter(
        (c) => c.messageIds.length > 0
      )
      return held.find((c) => c.status === ConversationStatuses.ACTIVE) ?? held[0]
    },
  })
}
