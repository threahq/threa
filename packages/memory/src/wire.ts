import { z } from "zod"
import {
  AUTHOR_TYPES,
  AUTHORED_BY_KINDS,
  KNOWLEDGE_TYPES,
  MEMO_RECALL_OUTCOMES,
  MEMO_SCOPES,
  MEMO_TYPES,
  MAX_SEARCH_PHRASES,
  MAX_SEARCH_REFINES,
  MAX_SEARCH_REFINE_CHARS,
  SEARCH_REFINEMENT_KINDS,
  STREAM_TYPES,
  type SearchRefinement,
} from "@threahq/types"
import type { MemoExplorerDetail, MemoExplorerResult } from "./memos/explorer-service"
import type { Memo } from "./memos/repository"
import type { RecallResult } from "./recall/prepared-recall"
import type { SearchCluster } from "./search/clusters"
import type { ConversationForMessage, SearchResult } from "./search/repository"

const MEMO_SEARCH_MAX_LIMIT = 100

export const searchMemosSchema = z.object({
  query: z.string().optional().default(""),
  exact: z.boolean().optional(),
  streams: z.array(z.string()).optional(),
  memoType: z.array(z.enum(MEMO_TYPES)).optional(),
  knowledgeType: z.array(z.enum(KNOWLEDGE_TYPES)).optional(),
  tags: z.array(z.string()).optional(),
  scope: z.enum(MEMO_SCOPES).optional(),
  before: z.string().datetime().optional(),
  after: z.string().datetime().optional(),
  ownerUserId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(MEMO_SEARCH_MAX_LIMIT).optional().default(20),
})

export const recallMemosSchema = z.object({
  query: z.string().trim().min(1),
})

const streamRefSchema = z.object({
  id: z.string(),
  type: z.string(),
  name: z.string().nullable(),
})

const memoSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  memoType: z.enum(MEMO_TYPES),
  sourceMessageId: z.string().nullable(),
  sourceConversationId: z.string().nullable(),
  title: z.string(),
  abstract: z.string(),
  keyPoints: z.array(z.string()),
  sourceMessageIds: z.array(z.string()),
  participantIds: z.array(z.string()),
  knowledgeType: z.enum(KNOWLEDGE_TYPES),
  tags: z.array(z.string()),
  parentMemoId: z.string().nullable(),
  status: z.string(),
  version: z.number().int(),
  revisionReason: z.string().nullable(),
  authoredByKind: z.enum(AUTHORED_BY_KINDS),
  sourceSessionId: z.string().nullable(),
  scope: z.enum(MEMO_SCOPES),
  scopeUserId: z.string().nullable(),
  ownerUserId: z.string().nullable(),
  dueAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  archivedAt: z.string().datetime().nullable(),
  earliestSourceAt: z.string().datetime().nullable(),
  latestSourceAt: z.string().datetime().nullable(),
})

export const memoSearchResultSchema = z.object({
  memo: memoSchema,
  distance: z.number(),
  sourceStream: streamRefSchema.nullable(),
  rootStream: streamRefSchema.nullable(),
})

const recalledMemoSchema = z.object({
  id: z.string(),
  title: z.string(),
  abstract: z.string(),
  knowledgeType: z.enum(KNOWLEDGE_TYPES),
  sourceMessageIds: z.array(z.string()),
  ownerUserId: z.string().nullable(),
  dueAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  earliestSourceAt: z.string().datetime().nullable(),
  latestSourceAt: z.string().datetime().nullable(),
  score: z.number(),
})

export const memoRecallSchema = z.object({
  data: z.array(recalledMemoSchema),
  outcome: z.enum(MEMO_RECALL_OUTCOMES),
})

const memoSourceMessageSchema = z.object({
  id: z.string(),
  streamId: z.string(),
  streamName: z.string(),
  authorId: z.string(),
  authorType: z.enum(AUTHOR_TYPES),
  authorName: z.string(),
  content: z.string(),
  createdAt: z.string().datetime(),
})

export const memoDetailSchema = memoSearchResultSchema.extend({
  sourceMessages: z.array(memoSourceMessageSchema),
  successorMemoId: z.string().nullable(),
  capturedByPersonaName: z.string().nullable(),
})

export type WireMemoSearchResult = z.infer<typeof memoSearchResultSchema>
export type WireMemoRecall = z.infer<typeof memoRecallSchema>
export type WireMemoDetail = z.infer<typeof memoDetailSchema>
export type WireMemoSourceMessage = z.infer<typeof memoSourceMessageSchema>

/** A query wrapped in double quotes, or `exact`, asks for an exact match on the unquoted text. */
export function normalizeMemoSearchMode(query: string, exact?: boolean): { query: string; exact: boolean } {
  const trimmed = query.trim()

  const isQuoted = trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')
  const unquoted = isQuoted ? trimmed.slice(1, -1).trim() : trimmed

  if (exact) {
    return { query: unquoted, exact: unquoted.length > 0 }
  }

  if (!isQuoted) {
    return { query: trimmed, exact: false }
  }

  return { query: unquoted, exact: unquoted.length > 0 }
}

function serializeMemo({
  cardVersion: _cardVersion,
  sourceStreamIds: _sourceStreamIds,
  requiresBrowse: _requiresBrowse,
  sharedRootStreamId: _sharedRootStreamId,
  ...memo
}: Memo) {
  return {
    ...memo,
    createdAt: memo.createdAt.toISOString(),
    updatedAt: memo.updatedAt.toISOString(),
    archivedAt: memo.archivedAt?.toISOString() ?? null,
    dueAt: memo.dueAt?.toISOString() ?? null,
    earliestSourceAt: memo.earliestSourceAt?.toISOString() ?? null,
    latestSourceAt: memo.latestSourceAt?.toISOString() ?? null,
  }
}

export function serializeMemoSearchResult(result: MemoExplorerResult): WireMemoSearchResult {
  return {
    memo: serializeMemo(result.memo),
    distance: result.distance,
    sourceStream: result.sourceStream,
    rootStream: result.rootStream,
  }
}

export function serializeMemoDetail(detail: MemoExplorerDetail): WireMemoDetail {
  return {
    ...serializeMemoSearchResult(detail),
    successorMemoId: detail.successorMemoId,
    capturedByPersonaName: detail.capturedByPersonaName,
    sourceMessages: detail.sourceMessages.map((message) => ({
      ...message,
      createdAt: message.createdAt.toISOString(),
    })),
  }
}

export function serializeMemoRecall({ outcome, memos }: RecallResult): WireMemoRecall {
  return {
    data: memos.map((memo) => ({
      ...memo,
      dueAt: memo.dueAt?.toISOString() ?? null,
      createdAt: memo.createdAt.toISOString(),
      earliestSourceAt: memo.earliestSourceAt?.toISOString() ?? null,
      latestSourceAt: memo.latestSourceAt?.toISOString() ?? null,
    })),
    outcome,
  }
}

const ARCHIVE_STATUSES = ["active", "archived"] as const

const searchRefinementSchema = z.union([
  z.string().trim().min(1).max(MAX_SEARCH_REFINE_CHARS),
  z.object({ kind: z.enum(SEARCH_REFINEMENT_KINDS), conversationId: z.string().min(1) }),
]) satisfies z.ZodType<SearchRefinement>

export const searchQuerySchema = z.object({
  query: z.string().optional().default(""),
  phrases: z.array(z.string().min(1)).max(MAX_SEARCH_PHRASES).optional(),
  from: z.string().optional(), // Single author ID
  with: z.array(z.string()).optional(), // User or persona IDs (AND logic)
  in: z.array(z.string()).optional(), // Stream IDs
  type: z.array(z.enum(STREAM_TYPES)).optional(), // Stream types (OR logic)
  status: z.array(z.enum(ARCHIVE_STATUSES)).optional(), // Archive status (active, archived)
  before: z.string().datetime().optional(), // Exclusive (<)
  after: z.string().datetime().optional(), // Inclusive (>=)
  exact: z.boolean().optional(), // Use ILIKE substring matching instead of full-text
  limit: z.coerce.number().int().min(1).max(100).optional(),
  deep: z.boolean().optional(), // Rewrite into alternative phrasings, fuse, and rerank
  refine: z.array(searchRefinementSchema).max(MAX_SEARCH_REFINES).optional(),
})

export function serializeSearchResult(result: SearchResult) {
  return {
    id: result.id,
    streamId: result.streamId,
    sequence: result.sequence.toString(),
    content: result.content,
    authorId: result.authorId,
    authorType: result.authorType,
    replyCount: result.replyCount,
    // Always include metadata (empty object when unset) to match other message responses.
    metadata: result.metadata ?? {},
    ...(result.editedAt != null && { editedAt: result.editedAt.toISOString() }),
    createdAt: result.createdAt.toISOString(),
    rank: result.rank,
  }
}

export function serializeConversationForMessage(result: ConversationForMessage) {
  return {
    id: result.id,
    streamId: result.streamId,
    topicSummary: result.topicSummary,
    summary: result.summary,
    status: result.status,
    messageCount: result.messageCount,
    participantIds: result.participantIds,
    firstMessageId: result.firstMessageId,
    firstMessageAt: result.firstMessageAt?.toISOString() ?? null,
    lastMessageAt: result.lastMessageAt?.toISOString() ?? null,
  }
}

export function serializeSearchCluster(cluster: SearchCluster) {
  return {
    conversation: cluster.conversation ? serializeConversationForMessage(cluster.conversation) : null,
    streamId: cluster.streamId,
    matchedVia: cluster.matchedVia,
    hits: cluster.hits.map(serializeSearchResult),
    memoIds: cluster.memoIds,
    score: cluster.score,
  }
}
