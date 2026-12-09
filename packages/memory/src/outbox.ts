import { OutboxRepository as BaseOutboxRepository, type OutboxEvent, type Querier } from "@threahq/backend-common"
import type { Visibility } from "@threahq/types"
import type { ConversationWithStaleness } from "./conversations/staleness"

interface StreamScopedPayload {
  workspaceId: string
  streamId: string
}

export interface ConversationCreatedOutboxPayload extends StreamScopedPayload {
  conversationId: string
  conversation: ConversationWithStaleness
  parentStreamId?: string
  streamVisibility?: Visibility
  settlingMessageIds?: string[]
}

export interface ConversationUpdatedOutboxPayload extends StreamScopedPayload {
  conversationId: string
  conversation: ConversationWithStaleness
  parentStreamId?: string
  streamVisibility?: Visibility
  settlingMessageIds?: string[]
  origin?: "staleness-sweep"
}

export interface ConversationMessageAssignedOutboxPayload extends StreamScopedPayload {
  messageId: string
  initiatingUserId?: string
  conversationId: string
  isPrimary: boolean
  reason: string
  parentStreamId?: string
  settling?: boolean
}

export interface ConversationMessageReassignedOutboxPayload extends StreamScopedPayload {
  messageId: string
  initiatingUserId?: string
  fromConversationId: string
  toConversationId: string
  reason: string
}

export interface MemoCreatedOutboxPayload extends StreamScopedPayload {
  memoId: string
  scopeUserId?: string
}

export interface MemoSharedChangedOutboxPayload extends StreamScopedPayload {
  memoId: string
}

export interface MemoryOutboxPayloadMap {
  "conversation:created": ConversationCreatedOutboxPayload
  "conversation:updated": ConversationUpdatedOutboxPayload
  "conversation:message_assigned": ConversationMessageAssignedOutboxPayload
  "conversation:message_reassigned": ConversationMessageReassignedOutboxPayload
  "memo:created": MemoCreatedOutboxPayload
  "memo:shared_changed": MemoSharedChangedOutboxPayload
}

export type MemoryOutboxEventType = keyof MemoryOutboxPayloadMap

export interface MemoryOutboxEvent<T extends MemoryOutboxEventType> {
  id: bigint
  eventType: T
  payload: MemoryOutboxPayloadMap[T]
  createdAt: Date
}

export function isMemoryOutboxEventType<T extends MemoryOutboxEventType>(
  event: OutboxEvent,
  eventType: T
): event is OutboxEvent & MemoryOutboxEvent<T> {
  return event.eventType === eventType
}

export const MemoryOutboxRepository = {
  insert: BaseOutboxRepository.insert as <T extends MemoryOutboxEventType>(
    client: Querier,
    eventType: T,
    payload: MemoryOutboxPayloadMap[T]
  ) => Promise<MemoryOutboxEvent<T>>,

  insertMany: BaseOutboxRepository.insertMany as <T extends MemoryOutboxEventType>(
    client: Querier,
    entries: Array<{ eventType: T; payload: MemoryOutboxPayloadMap[T] }>
  ) => Promise<MemoryOutboxEvent<T>[]>,
}
