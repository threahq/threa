import type { ConversationStatus } from "@threahq/types"

export interface EvalConversationSummary {
  id: string
  topicSummary: string | null
  summary?: string | null
  messageCount: number
  lastMessagePreview: string
  participantIds: string[]
  completenessScore: number
  status?: ConversationStatus
  lastActivityMinutesAgo?: number
  contextMessageIds?: string[]
}

export interface EvalMessage {
  id?: string
  authorId: string
  authorType: "user" | "persona"
  contentMarkdown: string
  minutesAgo?: number
}

export interface EvalReplyTarget {
  quotedMessageId: string
  conversationId: string
  topicSummary: string | null
  snippet: string
}

export interface BoundaryExtractionInput {
  newMessage: EvalMessage
  recentMessages?: EvalMessage[]
  activeConversations?: EvalConversationSummary[]
  replyTargets?: EvalReplyTarget[]
  streamType?: string
  category?:
    | "new-topic"
    | "continue-existing"
    | "topic-shift"
    | "resolution"
    | "ambiguous"
    | "reply"
    | "continuity"
    | "session-gap"
    | "merge-resistance"
}

export interface BoundaryExtractionOutput {
  input: BoundaryExtractionInput
  conversationId: string | null
  newConversationTopic?: string
  completenessUpdates?: Array<{
    conversationId: string
    score: number
    status: ConversationStatus
  }>
  reassignments?: Array<{
    messageId: string
    toConversationId: string | null
  }>
  confidence: number
  error?: string
}

export interface BoundaryExtractionExpected {
  expectNewConversation?: boolean
  expectConversationId?: string
  topicContains?: string[]
  topicNotContains?: string[]
  minConfidence?: number
  expectCompletenessUpdate?: {
    conversationId: string
    minScore?: number
    maxScore?: number
    status?: ConversationStatus
  }[]
  expectNoReassignments?: boolean
  expectReassignedMessageIds?: string[]
}
