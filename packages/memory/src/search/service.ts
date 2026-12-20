import type { MemoExplorerResult, MemoExplorerSearchParams } from "../memos/explorer-service"
import type { RelevanceScorerLike } from "../memos/relevance-scorer"
import { Pool } from "pg"
import {
  MessageSearchRepository,
  type ConversationSearchResult,
  type MessageHybridSearchParams,
  type SearchResult,
  type ResolvedFilters,
} from "./repository"
import type { EmbeddingServiceLike } from "../memos/embedding-service"
import { buildSearchClusters, type SearchCluster } from "./clusters"
import { logger, withTransaction } from "@threahq/backend-common"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import type { ArchiveStatus } from "@threahq/record"
import type { SearchRefinement, StreamType } from "@threahq/types"
import type { StreamGate } from "../host"
import {
  CONVERSATION_SEARCH_LIMIT,
  CONVERSATION_SEARCH_MAX_DISTANCE,
  hybridWeightsForQuery,
  MEMO_SEARCH_LIMIT,
  SEARCH_DEEP_CANDIDATE_POOL,
  SEARCH_RELEVANCE_FLOOR,
  SEARCH_RRF_K,
  SEARCH_SCORE_CANDIDATE_POOL,
  SEARCH_SCORE_SNIPPET_CHARS,
} from "./config"
import type { QueryExpanderLike } from "./query-expansion"
import type { SearchRefinerLike } from "./refine"

export type SemanticOutcome = "applied" | "not_requested" | "ai_budget_spent" | "embedding_failed"

export interface SearchFilters {
  authorId?: string
  userIds?: string[]
  streamIds?: string[]
  streamTypes?: StreamType[]
  archiveStatus?: ArchiveStatus[]
  before?: Date
  after?: Date
}

export interface SearchPermissions {
  accessibleStreamIds: string[]
  userId?: string
}

export interface SearchParams {
  workspaceId: string
  permissions: SearchPermissions
  query: string
  phrases?: string[]
  filters?: SearchFilters
  limit?: number
  exact?: boolean
  skipEmbedding?: boolean
  deep?: boolean
  refine?: SearchRefinement[]
}

export interface SearchResponse {
  results: SearchResult[]
  conversations: ConversationSearchResult[]
  excludedE2eStreamCount: number
  semantic: SemanticOutcome
}

export interface SearchClustersResponse extends SearchResponse {
  memos: MemoExplorerResult[]
  clusters: SearchCluster[]
  refine: { applied: boolean; note: string | null } | null
}

export interface MemoSearchLike {
  search(params: MemoExplorerSearchParams): Promise<MemoExplorerResult[]>
}

export interface SearchServiceDependencies {
  pool: Pool
  embeddingService: EmbeddingServiceLike
  queryExpander: QueryExpanderLike
  relevanceScorer: RelevanceScorerLike
  memoSearch: MemoSearchLike
  refiner: SearchRefinerLike
  streams: StreamGate
}

const DEFAULT_LIMIT = 20

export function fuseRankedLists(lists: SearchResult[][], k: number): SearchResult[] {
  const scoreById = new Map<string, number>()
  const resultById = new Map<string, SearchResult>()

  for (const list of lists) {
    list.forEach((result, index) => {
      const rank = index + 1
      scoreById.set(result.id, (scoreById.get(result.id) ?? 0) + 1 / (k + rank))
      if (!resultById.has(result.id)) {
        resultById.set(result.id, result)
      }
    })
  }

  const fused = [...resultById.values()]
  for (const result of fused) {
    result.rank = scoreById.get(result.id) ?? 0
  }

  fused.sort((a, b) => {
    const scoreDiff = (scoreById.get(b.id) ?? 0) - (scoreById.get(a.id) ?? 0)
    if (scoreDiff !== 0) return scoreDiff
    return b.createdAt.getTime() - a.createdAt.getTime()
  })

  return fused
}

export class SearchService {
  private pool: Pool
  private embeddingService: EmbeddingServiceLike
  private queryExpander: QueryExpanderLike
  private relevanceScorer: RelevanceScorerLike
  private memoSearch: MemoSearchLike
  private refiner: SearchRefinerLike
  private streams: StreamGate

  constructor(deps: SearchServiceDependencies) {
    this.pool = deps.pool
    this.embeddingService = deps.embeddingService
    this.queryExpander = deps.queryExpander
    this.relevanceScorer = deps.relevanceScorer
    this.memoSearch = deps.memoSearch
    this.refiner = deps.refiner
    this.streams = deps.streams
  }

  async search(params: SearchParams): Promise<SearchResponse> {
    const { results, conversations, excludedE2eStreamCount, semantic } = await this.runLegs(params, { memos: false })
    return { results, conversations, excludedE2eStreamCount, semantic }
  }

  async searchClusters(params: SearchParams): Promise<SearchClustersResponse> {
    const { streamIds, ...legs } = await this.runLegs(params, { memos: true })
    const clusters = await this.clusterResults({ workspaceId: params.workspaceId, streamIds, ...legs })
    const refines = params.refine?.filter((refine) => typeof refine !== "string" || refine.trim().length > 0) ?? []
    if (refines.length === 0) return { ...legs, clusters, refine: null }
    if (clusters.length === 0) return { ...legs, clusters, refine: { applied: true, note: null } }

    const refined = await this.refiner.refine({
      query: params.query,
      refines,
      clusters,
      memos: legs.memos,
      context: { workspaceId: params.workspaceId, userId: params.permissions.userId },
    })
    if (!refined) return { ...legs, clusters, refine: { applied: false, note: null } }

    const kept = refined.keep.map((index) => clusters[index]!)
    const keptHitRow = new Map(kept.flatMap((cluster, row) => cluster.hits.map((hit) => [hit.id, row] as const)))
    const keptConversationIds = new Set(
      kept.flatMap((cluster) => (cluster.conversation ? [cluster.conversation.id] : []))
    )
    const keptMemoIds = new Set(kept.flatMap((cluster) => cluster.memoIds))
    return {
      results: legs.results
        .filter((result) => keptHitRow.has(result.id))
        .sort((a, b) => keptHitRow.get(a.id)! - keptHitRow.get(b.id)!),
      conversations: legs.conversations.filter((conversation) => keptConversationIds.has(conversation.id)),
      memos: legs.memos.filter((result) => keptMemoIds.has(result.memo.id)),
      excludedE2eStreamCount: legs.excludedE2eStreamCount,
      semantic: legs.semantic,
      clusters: kept,
      refine: { applied: true, note: refined.note || null },
    }
  }

  private async runLegs(
    params: SearchParams,
    legs: { memos: boolean }
  ): Promise<Omit<SearchClustersResponse, "clusters" | "refine"> & { streamIds: string[] }> {
    const {
      workspaceId,
      permissions,
      query,
      phrases = [],
      filters = {},
      limit = DEFAULT_LIMIT,
      exact = false,
      skipEmbedding = false,
      deep = false,
    } = params

    logger.debug({ query, phrases, filters, workspaceId, exact, deep }, "Search request")

    const candidateStreamIds = this.resolveStreamIds(permissions.accessibleStreamIds, filters)

    const e2eStreamIds = await this.streams.filterSealed(this.pool, workspaceId, candidateStreamIds)
    const excludedE2eStreamCount = e2eStreamIds.length
    const streamIds =
      excludedE2eStreamCount === 0
        ? candidateStreamIds
        : (() => {
            const e2eSet = new Set(e2eStreamIds)
            return candidateStreamIds.filter((id) => !e2eSet.has(id))
          })()

    if (streamIds.length === 0) {
      logger.debug({ workspaceId, excludedE2eStreamCount }, "No accessible plaintext streams")
      return {
        results: [],
        conversations: [],
        memos: [],
        excludedE2eStreamCount,
        semantic: "not_requested",
        streamIds: [],
      }
    }

    const repoFilters: ResolvedFilters = {
      authorId: filters.authorId,
      streamTypes: filters.streamTypes,
      before: filters.before,
      after: filters.after,
    }

    if (exact) {
      const results = await MessageSearchRepository.exactSearch(this.pool, {
        workspaceId,
        query,
        phrases,
        streamIds,
        filters: repoFilters,
        limit,
      })
      return { results, conversations: [], memos: [], excludedE2eStreamCount, semantic: "not_requested", streamIds }
    }

    const normalizedQuery = query.trim()
    const memoQuery = [normalizedQuery, ...phrases].join(" ").trim()
    const runMemoLeg = legs.memos && memoQuery.length > 0 && filters.authorId === undefined
    if (runMemoLeg && !permissions.userId) throw new Error("Memo search requires the searching user")

    const { embedding: queryEmbedding, semantic } =
      !skipEmbedding && normalizedQuery
        ? await this.embedQuery(normalizedQuery, workspaceId)
        : { embedding: [], semantic: "not_requested" as const }

    const conversationLeg =
      queryEmbedding.length > 0
        ? MessageSearchRepository.conversationSearch(this.pool, {
            workspaceId,
            embedding: queryEmbedding,
            streamIds,
            filters: repoFilters,
            limit: CONVERSATION_SEARCH_LIMIT,
            maxDistance: CONVERSATION_SEARCH_MAX_DISTANCE,
          })
        : Promise.resolve([])

    const messageLeg =
      deep && queryEmbedding.length > 0
        ? this.deepSearch({
            normalizedQuery,
            queryEmbedding,
            phrases,
            streamIds,
            repoFilters,
            limit,
            workspaceId,
            userId: permissions.userId,
          })
        : this.singleQuerySearch({
            normalizedQuery,
            embedding: queryEmbedding,
            phrases,
            streamIds,
            repoFilters,
            limit,
            workspaceId,
            userId: permissions.userId,
          })

    const memoLeg =
      runMemoLeg && permissions.userId
        ? this.memoSearch.search({
            workspaceId,
            permissions: {
              accessibleStreamIds: streamIds,
              userId: permissions.userId,
              audiences: [{ kind: "users", userIds: [permissions.userId] }],
            },
            query: memoQuery,
            filters: { before: filters.before, after: filters.after },
            limit: MEMO_SEARCH_LIMIT,
            mode: "fast",
            ...(memoQuery === normalizedQuery && queryEmbedding.length > 0 ? { embedding: queryEmbedding } : {}),
          })
        : Promise.resolve([])

    const [results, conversations, memos] = await Promise.all([messageLeg, conversationLeg, memoLeg])
    return { results, conversations, memos, excludedE2eStreamCount, semantic, streamIds }
  }

  private async embedQuery(
    query: string,
    workspaceId: string
  ): Promise<{ embedding: number[]; semantic: SemanticOutcome }> {
    try {
      const embedding = await this.embeddingService.embed(query, { workspaceId, functionId: "search-query" })
      return { embedding, semantic: "applied" }
    } catch (error) {
      logger.warn({ error }, "Failed to generate embedding, falling back to keyword-only search")
      return { embedding: [], semantic: error instanceof AISpendDeniedError ? "ai_budget_spent" : "embedding_failed" }
    }
  }

  private async clusterResults(args: {
    workspaceId: string
    streamIds: string[]
    results: SearchResult[]
    conversations: ConversationSearchResult[]
    memos: MemoExplorerResult[]
  }): Promise<SearchCluster[]> {
    const { workspaceId, streamIds, results, conversations, memos } = args
    const resultIds = new Set(results.map((r) => r.id))
    const sourceIds = new Set([
      ...memos.flatMap((m) => m.memo.sourceMessageIds),
      ...conversations.flatMap((c) => (c.firstMessageId ? [c.firstMessageId] : [])),
    ])
    const [conversationByMessageId, sourceMessages] = await Promise.all([
      MessageSearchRepository.conversationsForMessages(this.pool, {
        workspaceId,
        messageIds: [...new Set([...resultIds, ...sourceIds])],
        streamIds,
      }),
      MessageSearchRepository.messagesByIds(this.pool, {
        workspaceId,
        ids: [...sourceIds].filter((id) => !resultIds.has(id)),
        streamIds,
      }),
    ])
    return buildSearchClusters({
      results,
      conversations,
      memos,
      conversationByMessageId,
      sourceMessages,
      k: SEARCH_RRF_K,
    })
  }

  private hybridSearch(params: MessageHybridSearchParams): Promise<SearchResult[]> {
    return withTransaction(this.pool, (client) => MessageSearchRepository.hybridSearch(client, params))
  }

  private async singleQuerySearch(params: {
    normalizedQuery: string
    embedding: number[]
    phrases: string[]
    streamIds: string[]
    repoFilters: ResolvedFilters
    limit: number
    workspaceId: string
    userId?: string
  }): Promise<SearchResult[]> {
    const { normalizedQuery, embedding, phrases, streamIds, repoFilters, limit, workspaceId, userId } = params

    const hasQuery = normalizedQuery.length > 0
    const hasEmbedding = embedding.length > 0

    if (!hasQuery || !hasEmbedding) {
      return MessageSearchRepository.fullTextSearch(this.pool, {
        workspaceId,
        query: normalizedQuery,
        phrases,
        streamIds,
        filters: repoFilters,
        limit,
      })
    }

    const candidates = await this.hybridSearch({
      workspaceId,
      query: normalizedQuery,
      phrases,
      embedding,
      streamIds,
      filters: repoFilters,
      limit: Math.max(limit, SEARCH_SCORE_CANDIDATE_POOL),
      ...hybridWeightsForQuery(normalizedQuery),
    })

    const ordered = await this.orderByRelevance(normalizedQuery, candidates, { workspaceId, userId })
    return ordered.slice(0, limit)
  }

  private async orderByRelevance(
    query: string,
    candidates: SearchResult[],
    context: { workspaceId: string; userId?: string }
  ): Promise<SearchResult[]> {
    if (candidates.length === 0) return candidates

    const scores = await this.relevanceScorer.score(
      query,
      candidates.map((candidate) => ({ abstract: candidate.content.slice(0, SEARCH_SCORE_SNIPPET_CHARS) })),
      context
    )
    if (!scores) return candidates

    return candidates
      .map((result, index) => ({ result, score: scores[index] ?? 0, index }))
      .filter((entry) => entry.score >= SEARCH_RELEVANCE_FLOOR)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map((entry) => entry.result)
  }

  private async deepSearch(args: {
    normalizedQuery: string
    queryEmbedding: number[]
    phrases: string[]
    streamIds: string[]
    repoFilters: ResolvedFilters
    limit: number
    workspaceId: string
    userId?: string
  }): Promise<SearchResult[]> {
    const { normalizedQuery, queryEmbedding, phrases, streamIds, repoFilters, limit, workspaceId, userId } = args

    const variants = await this.queryExpander.expand(normalizedQuery, { workspaceId })
    const queries = [normalizedQuery, ...variants]

    let embeddings: number[][]
    try {
      const variantEmbeddings =
        variants.length === 0
          ? []
          : await this.embeddingService.embedBatch(variants, { workspaceId, functionId: "search-query" })
      embeddings = [queryEmbedding, ...variantEmbeddings]
    } catch (error) {
      logger.warn({ error, workspaceId }, "Deep search embedding batch failed; falling back to single-query search")
      return this.singleQuerySearch({
        normalizedQuery,
        embedding: queryEmbedding,
        phrases,
        streamIds,
        repoFilters,
        limit,
        workspaceId,
        userId,
      })
    }

    const lists = await Promise.all(
      queries.map((q, i) =>
        this.hybridSearch({
          workspaceId,
          query: q,
          phrases,
          embedding: embeddings[i],
          streamIds,
          filters: repoFilters,
          limit: SEARCH_DEEP_CANDIDATE_POOL,
          ...hybridWeightsForQuery(q),
        })
      )
    )

    const fused = fuseRankedLists(lists, SEARCH_RRF_K)
    logger.debug(
      { workspaceId, variantCount: variants.length, candidateCount: fused.length },
      "Deep search fusion complete"
    )

    const scorePool = fused.slice(0, Math.max(limit, SEARCH_SCORE_CANDIDATE_POOL))
    const ordered = await this.orderByRelevance(normalizedQuery, scorePool, { workspaceId, userId })
    return ordered.slice(0, limit)
  }

  private resolveStreamIds(accessibleStreamIds: string[], filters: SearchFilters): string[] {
    if (filters.streamIds && filters.streamIds.length > 0) {
      const accessibleSet = new Set(accessibleStreamIds)
      return [...new Set(filters.streamIds)].filter((id) => accessibleSet.has(id))
    }
    return accessibleStreamIds
  }
}
