import type { PoolClient } from "pg"
import { ConversationRepository, type Conversation } from "./repository"
import { RecordStreamRepository, type RecordMessage } from "@threahq/record"
import { MemoryOutboxRepository } from "../outbox"
import { addStalenessFields } from "./staleness"
import { MessageConversationStateRepository } from "./settling-repository"
import { resolveConversationDelivery } from "./conversation-delivery"

export async function emitAssignmentEvents(
  client: PoolClient,
  params: {
    workspaceId: string
    message: Pick<RecordMessage, "id" | "streamId">
    conversationId: string
    created: boolean
    reason: string
    initiatingUserId?: string
    settling?: boolean
  }
): Promise<Conversation> {
  const { workspaceId, message, conversationId, created, reason, initiatingUserId, settling = false } = params

  const stream = await RecordStreamRepository.findById(client, workspaceId, message.streamId)
  const { parentStreamId, streamVisibility } = await resolveConversationDelivery(client, stream)

  const [refreshed] = await ConversationRepository.findByIds(client, workspaceId, [conversationId])
  if (!refreshed) {
    throw new Error(`Conversation ${conversationId} vanished during assignment`)
  }

  const settlingByConversation = await MessageConversationStateRepository.listSettlingByConversationIds(
    client,
    workspaceId,
    [refreshed.id]
  )

  await MemoryOutboxRepository.insert(client, created ? "conversation:created" : "conversation:updated", {
    workspaceId,
    streamId: message.streamId,
    conversationId: refreshed.id,
    conversation: addStalenessFields(refreshed),
    parentStreamId,
    streamVisibility,
    settlingMessageIds: settlingByConversation.get(refreshed.id) ?? [],
  })
  await MemoryOutboxRepository.insert(client, "conversation:message_assigned", {
    workspaceId,
    streamId: message.streamId,
    parentStreamId,
    messageId: message.id,
    ...(initiatingUserId && { initiatingUserId }),
    conversationId: refreshed.id,
    isPrimary: true,
    reason,
    settling,
  })

  return refreshed
}
