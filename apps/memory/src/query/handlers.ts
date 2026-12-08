import type { Request, Response } from "express"
import { z } from "zod"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import { decodeCursor, encodeCursor, HttpError, validateRequest } from "@threahq/backend-common"
import {
  normalizeMemoSearchMode,
  recallMemosSchema,
  searchMemosSchema,
  searchQuerySchema,
  serializeMemoDetail,
  serializeMemoRecall,
  serializeMemoSearchResult,
  serializeSearchCluster,
  serializeSearchResult,
  type SearchResult,
  type SemanticOutcome,
  type WireMemoDetail,
  type WireMemoRecall,
  type WireMemoSearchResult,
  type WireMemoSourceMessage,
} from "@threahq/memory"
import { principalOf } from "../auth/middleware"
import { invalidRequest } from "../validation"
import type {
  ConversationMessage,
  HitSource,
  LocatedConversation,
  MemoQueryService,
  MessageSearchAnswer,
  Owned,
  StreamLocation,
} from "./service"

/** Threa's memo detail, each source message carrying the link back to it in its source (null when the source gave none). */
interface StandaloneMemoDetail extends Owned<Omit<WireMemoDetail, "sourceMessages">> {
  sourceMessages: Array<WireMemoSourceMessage & { permalink: string | null }>
}

/** Threa's search-page hit, naming its author and stream and carrying the link back to it in its source. */
type StandaloneSearchHit = ReturnType<typeof serializeSearchResult> & HitSource

/** Threa's search-page answer with its source on every message hit; `semantic` says when it is keyword only (INV-11). */
interface StandaloneSearchResponse {
  results: StandaloneSearchHit[]
  clusters: Array<Omit<ReturnType<typeof serializeSearchCluster>, "hits"> & { hits: StandaloneSearchHit[] }>
  memos: Owned<WireMemoSearchResult>[]
  refine: { applied: boolean; note: string | null } | null
  semantic: SemanticOutcome
}

/** A conversation GAM grouped messages into, named by its stream and the channel a thread hangs under. */
interface StandaloneConversation extends StreamLocation {
  id: string
  streamId: string
  topicSummary: string | null
  summary: string | null
  status: string
  participantIds: string[]
  messageCount: number
  lastActivityAt: string
  createdAt: string
}

/** A conversation's message, carrying its author's name and the link back to it in its source like a search hit. */
interface StandaloneConversationMessage {
  id: string
  streamId: string
  content: string
  authorId: string
  authorType: string
  authorName: string | null
  createdAt: string
  editedAt?: string
  permalink: string | null
}

const memoParamsSchema = z.object({ workspaceId: z.string(), memoId: z.string().min(1) })
const conversationParamsSchema = z.object({ workspaceId: z.string(), conversationId: z.string().min(1) })
const listConversationsSchema = z.object({
  stream: z.string().min(1).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
})

function serializeConversation(conversation: LocatedConversation): StandaloneConversation {
  return {
    id: conversation.id,
    streamId: conversation.streamId,
    stream: conversation.stream,
    rootStream: conversation.rootStream,
    topicSummary: conversation.topicSummary,
    summary: conversation.summary,
    status: conversation.status,
    participantIds: conversation.participantIds,
    messageCount: conversation.messageIds.length,
    lastActivityAt: conversation.lastActivityAt.toISOString(),
    createdAt: conversation.createdAt.toISOString(),
  }
}

function serializeConversationMessage({
  message,
  authorName,
  permalink,
}: ConversationMessage): StandaloneConversationMessage {
  return {
    id: message.id,
    streamId: message.streamId,
    content: message.contentMarkdown,
    authorId: message.authorId,
    authorType: message.authorType,
    authorName,
    createdAt: message.createdAt.toISOString(),
    ...(message.editedAt !== null && { editedAt: message.editedAt.toISOString() }),
    permalink,
  }
}

export function createQueryHandlers(deps: { memoQueryService: MemoQueryService }) {
  const { memoQueryService } = deps
  return {
    async searchMemos(req: Request, res: Response) {
      const { query, exact, streams, memoType, knowledgeType, tags, scope, before, after, ownerUserId, limit } =
        validateRequest(searchMemosSchema, req.body, invalidRequest("body"))
      if (streams !== undefined) {
        throw new HttpError("The streams filter is not supported by the memory service", {
          status: 400,
          code: "UNSUPPORTED_FILTER",
        })
      }
      const results = await memoQueryService.search(principalOf(req, "user"), {
        ...normalizeMemoSearchMode(query, exact),
        filters: {
          memoTypes: memoType,
          knowledgeTypes: knowledgeType,
          tags,
          scope,
          before: before ? new Date(before) : undefined,
          after: after ? new Date(after) : undefined,
          ownerUserId,
        },
        limit,
      })
      const data: Owned<WireMemoSearchResult>[] = results.map((result) => ({
        ...serializeMemoSearchResult(result),
        owner: result.owner,
      }))
      res.json({ data })
    },

    async recallMemos(req: Request, res: Response) {
      const { query } = validateRequest(recallMemosSchema, req.body, invalidRequest("body"))
      const result = await memoQueryService.recall(principalOf(req, "user"), query)
      const { data, outcome } = serializeMemoRecall(result)
      const owned: Owned<WireMemoRecall["data"][number]>[] = data.map((memo, index) => ({
        ...memo,
        owner: result.memos[index]!.owner,
      }))
      res.json({ data: owned, outcome })
    },

    async searchMessages(req: Request, res: Response) {
      const {
        with: withParticipants,
        in: inStreams,
        status,
        from,
        type,
        before,
        after,
        ...pipeline
      } = validateRequest(searchQuerySchema, req.body, invalidRequest("body"))
      if (withParticipants !== undefined || inStreams !== undefined || status !== undefined) {
        throw new HttpError("The with, in and status filters are not supported by the memory service", {
          status: 400,
          code: "UNSUPPORTED_FILTER",
        })
      }
      let answer: MessageSearchAnswer
      try {
        answer = await memoQueryService.searchMessages(principalOf(req, "user"), {
          ...pipeline,
          filters: {
            authorId: from,
            streamTypes: type,
            before: before ? new Date(before) : undefined,
            after: after ? new Date(after) : undefined,
          },
        })
      } catch (error) {
        if (error instanceof AISpendDeniedError) {
          throw new HttpError("The workspace's AI budget for today is spent", { status: 429, code: "AI_BUDGET_SPENT" })
        }
        throw error
      }
      const { search, sources } = answer
      const withSource = (hit: SearchResult): StandaloneSearchHit => ({
        ...serializeSearchResult(hit),
        ...sources.get(hit.id)!,
      })
      const data: StandaloneSearchResponse = {
        results: search.results.map(withSource),
        clusters: search.clusters.map((cluster) => ({
          ...serializeSearchCluster(cluster),
          hits: cluster.hits.map(withSource),
        })),
        memos: search.memos.map((result) => ({ ...serializeMemoSearchResult(result), owner: result.owner })),
        refine: search.refine,
        semantic: search.semantic,
      }
      res.json(data)
    },

    async getMemo(req: Request, res: Response) {
      const { memoId } = validateRequest(memoParamsSchema, req.params, invalidRequest("params"))
      const found = await memoQueryService.get(principalOf(req, "user"), memoId)
      if (!found) throw new HttpError("Memo not found", { status: 404, code: "NOT_FOUND" })
      const detail = serializeMemoDetail(found.detail)
      const data: StandaloneMemoDetail = {
        ...detail,
        owner: found.detail.owner,
        sourceMessages: detail.sourceMessages.map((message) => ({
          ...message,
          permalink: found.permalinks.get(message.id) ?? null,
        })),
      }
      res.json({ data })
    },

    async listConversations(req: Request, res: Response) {
      const { stream, cursor, limit } = validateRequest(listConversationsSchema, req.query, invalidRequest("query"))
      const after = cursor === undefined ? undefined : decodeCursor(cursor)
      const page = await memoQueryService.listConversations(principalOf(req, "user"), {
        streamId: stream,
        limit,
        after: after && { lastActivityAt: after.sortKey, id: after.id },
      })
      if (!page) throw new HttpError("Stream not found", { status: 404, code: "NOT_FOUND" })
      const last = page.conversations.at(-1)
      res.json({
        data: page.conversations.map(serializeConversation),
        hasMore: page.hasMore,
        ...(page.hasMore && last && { cursor: encodeCursor(last.lastActivityAt, last.id) }),
      })
    },

    async getConversation(req: Request, res: Response) {
      const { conversationId } = validateRequest(conversationParamsSchema, req.params, invalidRequest("params"))
      const found = await memoQueryService.getConversation(principalOf(req, "user"), conversationId)
      if (!found) throw new HttpError("Conversation not found", { status: 404, code: "NOT_FOUND" })
      res.json({
        data: {
          ...serializeConversation(found.conversation),
          messages: found.messages.map(serializeConversationMessage),
          hasMoreMessages: found.hasMoreMessages,
        },
      })
    },
  }
}
