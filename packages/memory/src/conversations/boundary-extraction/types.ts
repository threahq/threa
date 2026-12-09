import { z } from "zod"
import { CONVERSATION_STATUSES } from "@threahq/types"
import type { RecordMessage as Message } from "@threahq/record"
import type { LinkPreviewContext } from "../../link-preview-context"

const messageAssignmentSchema = z.object({
  conversationId: z.string().nullable(),
  isPrimary: z.boolean(),
})

const reassignmentSchema = z.object({
  messageId: z.string(),
  toConversationId: z.string().nullable(),
  reason: z.string(),
  confidence: z.number().optional(),
})

const completenessUpdateSchema = z.object({
  conversationId: z.string(),
  score: z.number(),
  status: z.enum(CONVERSATION_STATUSES),
  summary: z.string().optional(),
})

const extractionResultSchema = z.object({
  assignments: z.array(messageAssignmentSchema),
  newConversationTopic: z.string().optional(),
  newConversationSummary: z.string().optional(),
  reassignments: z.array(reassignmentSchema).optional(),
  completenessUpdates: z.array(completenessUpdateSchema).optional(),
  confidence: z.number(),
})

export type MessageAssignment = z.infer<typeof messageAssignmentSchema>
export type Reassignment = z.infer<typeof reassignmentSchema>
export type CompletenessUpdate = z.infer<typeof completenessUpdateSchema>
export type ExtractionResult = z.infer<typeof extractionResultSchema>

export interface ConversationSummary {
  id: string
  topicSummary: string | null
  summary: string | null
  messageCount: number
  lastMessagePreview: string
  participantIds: string[]
  completenessScore: number
  status: (typeof CONVERSATION_STATUSES)[number]
  lastActivityAt: Date
  contextMessageIds: string[]
}

export interface AttachmentExtractContext {
  filename: string
  mimeType: string
  contentType: string | null
  summary: string | null
  fullText: string | null
}

export interface ReplyTarget {
  quotedMessageId: string
  conversationId: string
  topicSummary: string | null
  snippet: string
}

export interface ExtractionContext {
  newMessage: Message
  recentMessages: Message[]
  activeConversations: ConversationSummary[]
  streamType: string
  replyTargets?: ReplyTarget[]
  attachmentsByMessageId?: Map<string, AttachmentExtractContext[]>
  linkPreviewsByMessageId?: Map<string, LinkPreviewContext[]>
  workspaceId: string
}

export interface SplitGroup {
  title: string
  summary?: string
  messageIds: string[]
}

export interface SplitContext {
  conversationId: string
  topicSummary: string | null
  summary: string | null
  messages: Message[]
  streamType: string
  workspaceId: string
}

export interface SplitProposal {
  groups: SplitGroup[]
  confidence: number
  reasoning: string | null
}

export interface BoundaryExtractor {
  extract(context: ExtractionContext): Promise<ExtractionResult>
  splitConversation(context: SplitContext): Promise<SplitProposal>
}
