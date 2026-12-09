import type { ConversationWithStaleness } from "@threahq/types"

export const CONVERSATION_COLOR_COUNT = 8

export function conversationColor(colorIndex: number, alpha?: number): string {
  const channels = `var(--conversation-${(colorIndex % CONVERSATION_COLOR_COUNT) + 1})`
  return alpha != null ? `hsl(${channels} / ${alpha})` : `hsl(${channels})`
}

export interface ConversationOverlayModel {
  conversations: ConversationWithStaleness[]
  conversationsById: Map<string, ConversationWithStaleness>
  colorIndexById: Map<string, number>
  conversationIdByMessageId: Map<string, string>
}

export function buildConversationOverlayModel(
  conversations: ConversationWithStaleness[],
  streamId: string
): ConversationOverlayModel {
  const ordered = conversations
    .filter((c) => c.streamId === streamId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))

  const conversationsById = new Map<string, ConversationWithStaleness>()
  const colorIndexById = new Map<string, number>()
  const conversationIdByMessageId = new Map<string, string>()
  ordered.forEach((conversation, index) => {
    conversationsById.set(conversation.id, conversation)
    colorIndexById.set(conversation.id, index % CONVERSATION_COLOR_COUNT)
    for (const messageId of conversation.messageIds) {
      conversationIdByMessageId.set(messageId, conversation.id)
    }
  })

  return { conversations: ordered, conversationsById, colorIndexById, conversationIdByMessageId }
}

export function sortConversationsByTemporalProximity(
  conversations: readonly ConversationWithStaleness[],
  messageCreatedAt: string
): ConversationWithStaleness[] {
  const messageTime = Date.parse(messageCreatedAt)
  if (!Number.isFinite(messageTime)) throw new RangeError(`Invalid message createdAt: ${messageCreatedAt}`)

  return conversations
    .map((conversation) => {
      const createdAt = Date.parse(conversation.createdAt)
      if (!Number.isFinite(createdAt)) {
        throw new RangeError(`Invalid conversation createdAt: ${conversation.createdAt}`)
      }
      return { conversation, createdAt }
    })
    .sort(
      (a, b) =>
        Math.abs(a.createdAt - messageTime) - Math.abs(b.createdAt - messageTime) ||
        a.createdAt - b.createdAt ||
        a.conversation.id.localeCompare(b.conversation.id)
    )
    .map(({ conversation }) => conversation)
}

export function buildMessageConversationMap(conversations: ConversationWithStaleness[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const conversation of conversations) {
    for (const messageId of conversation.secondaryMessageIds) map.set(messageId, conversation.id)
  }
  for (const conversation of conversations) {
    for (const messageId of conversation.messageIds) map.set(messageId, conversation.id)
  }
  return map
}

export interface ConversationRevival {
  conversationId: string
  streamId: string
  topicSummary: string | null
  previousActivityAt?: string
}

export interface ConversationRowAnnotation {
  conversationId: string | null
  blockStart: boolean
}

export interface ConversationOverlayContext {
  model: ConversationOverlayModel
  focusedConversationId: string | null
  onToggleFocus: (conversationId: string) => void
  onReassignMessage: (messageId: string, toConversationId: string | null) => void
  pendingMessageIds: ReadonlySet<string>
  observeRow: (element: HTMLElement, conversationId: string) => () => void
}
