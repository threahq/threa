import { ulid } from "ulid"
import type { Conversation } from "@threahq/memory"
import { MemoStatuses, MemoTypes, ConversationStatuses } from "@threahq/types"
import { renderMessagesXml, type Memo } from "@threahq/memory"
import type { EvalClassifierMessage, EvalExistingMemo } from "../suites/memo-classifier/types"

export function formatEvalMessages(messages: EvalClassifierMessage[], now: Date): string {
  return renderMessagesXml(
    messages.map((m, i) => ({
      id: m.id ?? `msg_${ulid()}`,
      authorType: m.authorType,
      authorId: m.authorId,
      authorName: m.authorName,
      contentMarkdown: m.contentMarkdown,
      createdAt: new Date(now.getTime() - (m.minutesAgo ?? (messages.length - i) * 2) * 60_000),
    })),
    { includeIds: true, relativeTo: now }
  )
}

export function toConversation(input: { topicSummary: string | null; participantIds: string[] }): Conversation {
  const now = new Date()
  return {
    id: `conv_${ulid()}`,
    streamId: `stream_${ulid()}`,
    workspaceId: `ws_${ulid()}`,
    messageIds: [],
    participantIds: input.participantIds,
    secondaryMessageIds: [],
    topicSummary: input.topicSummary,
    summary: null,
    completenessScore: 5,
    confidence: 0.9,
    status: ConversationStatuses.ACTIVE,
    parentConversationId: null,
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now,
  }
}

export function toMemo(m: EvalExistingMemo, conversationId: string): Memo {
  const createdAt = new Date(Date.now() - (m.createdDaysAgo ?? 1) * 24 * 60 * 60 * 1000)
  return {
    id: `memo_${ulid()}`,
    workspaceId: "ws_eval",
    memoType: MemoTypes.CONVERSATION,
    sourceMessageId: null,
    sourceConversationId: conversationId,
    title: m.title,
    abstract: m.abstract,
    keyPoints: [],
    sourceMessageIds: [],
    participantIds: [],
    knowledgeType: m.knowledgeType ?? "context",
    tags: [],
    parentMemoId: null,
    status: MemoStatuses.ACTIVE,
    version: 1,
    cardVersion: 1,
    revisionReason: null,
    authoredByKind: "pipeline",
    sourceSessionId: null,
    scope: "workspace",
    scopeUserId: null,
    originWorkspaceId: null,
    sharedRootStreamId: null,
    ownerUserId: m.ownerUserId ?? null,
    dueAt: null,
    createdAt,
    updatedAt: createdAt,
    sourceStreamIds: null,
    requiresBrowse: false,
    archivedAt: null,
    earliestSourceAt: null,
    latestSourceAt: null,
  }
}
