import type { PoolClient } from "pg"
import { ConversationRepository } from "./repository"
import { MessageConversationStateRepository, type SettledByReason, type SettlingRow } from "./settling-repository"
import { RecordStreamRepository } from "@threahq/record"
import { MemoryOutboxRepository } from "../outbox"
import { addStalenessFields } from "./staleness"
import { resolveConversationDelivery } from "./conversation-delivery"

export async function settleMessagesOnEngagement(
  client: PoolClient,
  workspaceId: string,
  messageIds: string[],
  settledBy: SettledByReason = "engagement"
): Promise<void> {
  const settled = await MessageConversationStateRepository.settle(client, workspaceId, messageIds, settledBy)
  await emitSettledConversationUpdates(client, workspaceId, settled)
}

export async function emitSettledConversationUpdates(
  client: PoolClient,
  workspaceId: string,
  settled: SettlingRow[]
): Promise<void> {
  if (settled.length === 0) return

  const conversationIds = [...new Set(settled.map((row) => row.conversationId))]
  const conversations = await ConversationRepository.findByIds(client, workspaceId, conversationIds)
  if (conversations.length === 0) return

  const settlingByConversation = await MessageConversationStateRepository.listSettlingByConversationIds(
    client,
    workspaceId,
    conversationIds
  )

  const deliveryByStreamId = new Map<string, Awaited<ReturnType<typeof resolveConversationDelivery>>>()
  const events = []
  for (const conversation of conversations) {
    let delivery = deliveryByStreamId.get(conversation.streamId)
    if (!delivery) {
      delivery = await resolveConversationDelivery(
        client,
        await RecordStreamRepository.findById(client, workspaceId, conversation.streamId)
      )
      deliveryByStreamId.set(conversation.streamId, delivery)
    }
    events.push({
      eventType: "conversation:updated" as const,
      payload: {
        workspaceId,
        streamId: conversation.streamId,
        conversationId: conversation.id,
        conversation: addStalenessFields(conversation),
        parentStreamId: delivery.parentStreamId,
        streamVisibility: delivery.streamVisibility,
        settlingMessageIds: settlingByConversation.get(conversation.id) ?? [],
      },
    })
  }
  await MemoryOutboxRepository.insertMany(client, events)
}
