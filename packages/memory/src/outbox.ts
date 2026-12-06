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
  /** For thread conversations, the parent channel's stream ID (for discoverability) */
  parentStreamId?: string
  /** Visibility of the conversation's access-root stream (the parent channel for
   *  a thread). Drives board delivery beyond the stream room: `guest_public` →
   *  the whole workspace, `public` → users with browse; otherwise only the
   *  stream's own members, via the stream room (INV-62). */
  streamVisibility?: Visibility
  /** Members of this conversation whose assignment is still settling (provisional
   *  low-confidence placement). Omitted by emitters that don't read the state;
   *  an explicit `[]` means "nothing settling here". */
  settlingMessageIds?: string[]
}

export interface ConversationUpdatedOutboxPayload extends StreamScopedPayload {
  conversationId: string
  conversation: ConversationWithStaleness
  /** For thread conversations, the parent channel's stream ID (for discoverability) */
  parentStreamId?: string
  /** See {@link ConversationCreatedOutboxPayload.streamVisibility}. */
  streamVisibility?: Visibility
  /** See {@link ConversationCreatedOutboxPayload.settlingMessageIds}. */
  settlingMessageIds?: string[]
  /**
   * Set when the update is a pure status fade from the staleness sweep — no
   * new content. The memo accumulator skips these instead of re-queueing the
   * conversation for extraction.
   */
  origin?: "staleness-sweep"
}

/**
 * Emitted when a message is assigned to a conversation (primary or secondary).
 * The frontend uses this to update its per-message conversation membership map
 * without refetching the conversation aggregate.
 */
export interface ConversationMessageAssignedOutboxPayload extends StreamScopedPayload {
  messageId: string
  /** Human who initiated an explicit structural assignment; absent for extractor-driven placement. */
  initiatingUserId?: string
  conversationId: string
  isPrimary: boolean
  reason: string
  /** For thread messages, the parent channel's stream ID so the parent-channel
   *  room also receives the membership update. */
  parentStreamId?: string
  /** Whether this assignment is provisional (low extractor confidence). */
  settling?: boolean
}

/**
 * Emitted when the boundary extractor moves a previously-classified message's
 * primary assignment from one conversation to another. Carries both ends so the
 * frontend can update its membership map in a single hop.
 */
export interface ConversationMessageReassignedOutboxPayload extends StreamScopedPayload {
  messageId: string
  /** Human who initiated an explicit structural reassignment; absent for extractor-driven placement. */
  initiatingUserId?: string
  fromConversationId: string
  toConversationId: string
  reason: string
}

/**
 * A memo was captured, for the room it was captured from.
 *
 * STREAM-scoped to the memo's source root and carries the id alone — the memory
 * explorer only invalidates on it, and every payload is copied verbatim into
 * `sync_log` and replayed on catch-up for weeks, so content here would outlive
 * the emit. `scopeUserId` is set for a `user`-scoped memo (private to its owner
 * even inside a shared stream), which routes to that user instead of the room.
 */
export interface MemoCreatedOutboxPayload extends StreamScopedPayload {
  memoId: string
  scopeUserId?: string
}

/**
 * A memo captured from a shared channel changed or retired without a new memo
 * being created, so the channel's partner re-pulls it now. Internal: never
 * broadcast or logged. `streamId` is the shared channel the memo is stamped with.
 */
export interface MemoSharedChangedOutboxPayload extends StreamScopedPayload {
  memoId: string
}

/** The outbox events memory writes. A host's payload map extends this one. */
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
