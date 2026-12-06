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
 * settling row. The stream row is locked before the lookup so two placements
 * racing in one stream can't both mint (INV-20). The message's own threads
 * follow it there; the caller holds the message's row lock.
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
  await client.query(sql`SELECT id FROM streams WHERE id = ${stream.id} AND workspace_id = ${workspaceId} FOR UPDATE`)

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
 * A reply in a message-anchored thread joins its anchor's conversation. Until
 * the anchor has one, the thread holds its own, which the anchor's placement
 * later folds into the anchor's (`moveThreadsWithAnchors`). The anchor row is
 * share-locked: a pass moving the anchor holds it, so the reply reads the
 * anchor's placement only after that pass commits and can't land behind it.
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
  await client.query(sql`SELECT id FROM messages WHERE id = ${anchorId} AND workspace_id = ${workspaceId} FOR SHARE`)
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
