import type { PoolClient } from "pg"
import { advisoryXactLock, sql } from "@threahq/backend-common"
import { ConversationRepository, type Conversation } from "./repository"
import type { RecordMessage } from "@threahq/record"
import type { ContextEnrichment } from "../host"
import type { PlacementStream } from "./extraction-eligibility"
import { emitAssignmentEvents } from "./assignment-events"
import { resolveEventAnchoredParentConversationId } from "./parent-conversation"
import { emitThreadMoves, moveThreadsWithAnchors } from "./thread-follows-anchor"
import { conversationId } from "@threahq/backend-common"
import { ConversationStatuses } from "@threahq/types"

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

export async function lockThreadPlacement(client: PoolClient, workspaceId: string, thread: PlacementStream) {
  await advisoryXactLock(client, "thread-placement", thread.id)
  const anchor = await client.query(
    sql`SELECT id FROM messages WHERE id = ${thread.parentAnchorId!} AND workspace_id = ${workspaceId} FOR SHARE`
  )
  return anchor.rows.length > 0
}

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
