import {
  type MemoAudience,
  MemoRepository,
  MessageSearchRepository,
  classifyMemoQueryIntent,
  hybridWeightsForQuery,
} from "@threahq/memory"
import { threaMemoryQueries } from "../../memos"
import type { Pool } from "pg"
import { z } from "zod"
import { withClient, withTransaction, type Querier } from "../../../db"
import {
  AISpendDeniedError,
  composeAbortSignal,
  isAbortError,
  type AI,
  type ConfigResolver,
} from "@threahq/agent-runtime"
import type { ResearcherConfig } from "../../../lib/ai/config-resolver"
import { COMPONENT_PATHS } from "../../../lib/ai/config-resolver"
import { StreamTypes, type AuthoredByKind, type TraceSource } from "@threahq/types"
import type { EmbeddingServiceLike } from "@threahq/memory"
import { MessageRepository, type Message } from "../../messaging"
import { SearchRepository } from "../../search"
import { StreamRepository, type Stream } from "../../streams"
import { AttachmentRepository } from "../../attachments"
import { PeoplePurposes, UserRepository } from "../../workspaces"
import type { PeopleResolverLike, PersonResolution } from "./people-resolver"
import {
  computeAgentAccessSpec,
  memoAudienceForSpec,
  resolveMemoViewer,
  resolvePeopleViewer,
  type AgentAccessSpec,
} from "./access-spec"
import {
  formatPeopleSection,
  formatRetrievedContext,
  enrichMessageSearchResults,
  type EnrichedMemoResult,
  type EnrichedMessageResult,
  type EnrichedAttachmentResult,
  type RawMessageSearchResult,
} from "./context-formatter"
import {
  resolveQuoteReplies,
  renderMessageWithQuoteContext,
  extractAppendedQuoteContext,
  DEFAULT_MAX_QUOTE_DEPTH,
} from "../quote-resolver"
import { logger } from "../../../lib/logger"
import { truncateCodePoints } from "../../../lib/truncate"
import { workspaceHomeUrl, workspaceMemoUrl, workspaceMessageUrl, workspaceStreamUrl } from "../workspace-links"
import {
  PEOPLE_MAX_AUTHOR_SEARCHES,
  PEOPLE_MAX_REFERENCES,
  PEOPLE_ROSTER_LIMIT,
  WORKSPACE_AGENT_MAX_PLANNED_QUERIES,
  WORKSPACE_AGENT_MAX_RESULTS_PER_SEARCH,
  WORKSPACE_AGENT_MAX_ROOM_RESULTS_PER_SEARCH,
  WORKSPACE_AGENT_MAX_SOURCES_PER_MEMO,
  WORKSPACE_AGENT_PLANNER_TIMEOUT_MS,
  WORKSPACE_AGENT_SYSTEM_PROMPT,
} from "./config"
import { buildBaselineQueries } from "./query/baseline-queries"

export interface WorkspaceSourceItem {
  type: "web" | "workspace"
  traceType?: TraceSource["type"]
  title: string
  url: string
  snippet?: string
  memoId?: string
  streamId?: string
  streamName?: string
  messageId?: string
  authorName?: string
  authoredByKind?: AuthoredByKind
}

export type WorkspaceAgentPartialReason = "user_abort" | "timeout"

export interface WorkspaceAgentSubstep {
  text: string
  at: string
}

export interface WorkspaceAgentResult {
  retrievedContext: string | null
  sources: WorkspaceSourceItem[]
  memos: EnrichedMemoResult[]
  messages: EnrichedMessageResult[]
  attachments?: EnrichedAttachmentResult[]
  substeps: WorkspaceAgentSubstep[]
  partial?: boolean
  partialReason?: WorkspaceAgentPartialReason
}

export interface WorkspaceAgentInput {
  workspaceId: string
  streamId: string
  query: string
  conversationHistory: Message[]
  invokingUserId: string
  signal?: AbortSignal
  onSubstep?: (text: string) => void
  deadlineAt?: number
  timezone?: string
}

export interface WorkspaceAgentDeps {
  pool: Pool
  ai: AI
  configResolver: ConfigResolver
  embeddingService: EmbeddingServiceLike
  peopleResolver: PeopleResolverLike
}

const retrievalPlanSchema = z.object({
  reasoning: z.string(),
  queries: z.array(
    z.object({
      target: z.enum(["memos", "messages", "attachments"]),
      type: z.enum(["semantic", "exact"]),
      query: z.string(),
    })
  ),
  people: z.array(z.string()),
})

type SearchQuery = z.infer<typeof retrievalPlanSchema>["queries"][number] & { authorId?: string }

interface PersonName {
  name: string
  slug: string
}

interface MemoReaders {
  viewerUserId: string | undefined
  audiences: readonly MemoAudience[]
}

async function roomRootIds(db: Querier, stream: Stream): Promise<string[]> {
  const root = stream.rootStreamId
    ? await StreamRepository.findById(db, stream.workspaceId, stream.rootStreamId)
    : stream
  if (!root || root.type !== StreamTypes.ASIDE || !root.parentStreamId) return [stream.rootStreamId ?? stream.id]
  const host = await StreamRepository.findById(db, stream.workspaceId, root.parentStreamId)
  return host ? [root.id, host.rootStreamId ?? host.id] : [root.id]
}

function mergeMemoResults(existing: EnrichedMemoResult[], incoming: EnrichedMemoResult[]): EnrichedMemoResult[] {
  const merged = [...existing]
  const seen = new Set(existing.map((memo) => memo.memo.id))

  for (const memo of incoming) {
    if (seen.has(memo.memo.id)) continue
    seen.add(memo.memo.id)
    merged.push(memo)
  }

  return merged
}

function messageAsSearchResult(message: Message): RawMessageSearchResult {
  return {
    id: message.id,
    streamId: message.streamId,
    content: message.contentMarkdown,
    authorId: message.authorId,
    authorType: message.authorType,
    createdAt: message.createdAt,
  }
}

function mergeMessageResults(
  existing: EnrichedMessageResult[],
  incoming: EnrichedMessageResult[]
): EnrichedMessageResult[] {
  const merged = [...existing]
  const seen = new Set(existing.map((message) => message.id))

  for (const message of incoming) {
    if (seen.has(message.id)) continue
    seen.add(message.id)
    merged.push(message)
  }

  return merged
}

function mergeAttachmentResults(
  existing: EnrichedAttachmentResult[],
  incoming: EnrichedAttachmentResult[]
): EnrichedAttachmentResult[] {
  const merged = [...existing]
  const seen = new Set(existing.map((attachment) => attachment.id))

  for (const attachment of incoming) {
    if (seen.has(attachment.id)) continue
    seen.add(attachment.id)
    merged.push(attachment)
  }

  return merged
}

export class WorkspaceAgent {
  constructor(private readonly deps: WorkspaceAgentDeps) {}

  async search(input: WorkspaceAgentInput): Promise<WorkspaceAgentResult> {
    const { pool } = this.deps
    const { workspaceId, streamId, invokingUserId } = input
    const substeps: WorkspaceAgentSubstep[] = []

    this.emitSubstep(substeps, "Checking workspace access…", input.onSubstep)

    const earlyExit = this.checkAbortOrDeadline(input)
    if (earlyExit) {
      return this.buildPartialResult([], [], [], workspaceId, input.timezone, substeps, earlyExit)
    }

    const fetchedData = await withClient(pool, async (client) => {
      const stream = await StreamRepository.findById(client, workspaceId, streamId)
      if (!stream) {
        return { stream: null, accessSpec: null, accessibleStreamIds: null, roomStreamIds: [], names: new Map() }
      }

      const accessSpec = await computeAgentAccessSpec(client, {
        stream,
        invokingUserId,
      })

      const accessibleStreamIds = await SearchRepository.getAccessibleStreamsForAgent(client, accessSpec, workspaceId)

      const accessible = new Set(accessibleStreamIds)
      const roomStreamIds = (
        await SearchRepository.expandStreamIdsWithThreads(client, workspaceId, await roomRootIds(client, stream))
      ).filter((id) => accessible.has(id))

      const authorIds = new Set([invokingUserId, ...input.conversationHistory.map((message) => message.authorId)])
      const names = new Map<string, PersonName>(
        (await UserRepository.findByIds(client, workspaceId, [...authorIds])).map((user) => [
          user.id,
          { name: user.name, slug: user.slug },
        ])
      )

      return { stream, accessSpec, accessibleStreamIds, roomStreamIds, names }
    })

    if (!fetchedData.stream || !fetchedData.accessSpec || !fetchedData.accessibleStreamIds) {
      logger.warn({ streamId }, "Stream not found for workspace agent")
      return this.emptyResult(substeps)
    }

    logger.info(
      {
        query: input.query,
        accessSpecType: fetchedData.accessSpec.type,
        accessibleStreamCount: fetchedData.accessibleStreamIds.length,
        accessibleStreamIds: fetchedData.accessibleStreamIds.slice(0, 10),
      },
      "Workspace agent computed access"
    )

    if (fetchedData.accessibleStreamIds.length === 0) {
      logger.warn(
        { query: input.query, accessSpec: fetchedData.accessSpec },
        "No accessible streams for workspace agent"
      )
      return this.emptyResult(substeps)
    }

    return this.runSearchLoop(
      pool,
      input,
      fetchedData.accessSpec,
      fetchedData.accessibleStreamIds,
      fetchedData.roomStreamIds,
      fetchedData.names,
      substeps
    )
  }

  private async runSearchLoop(
    pool: Pool,
    input: WorkspaceAgentInput,
    accessSpec: AgentAccessSpec,
    accessibleStreamIds: string[],
    roomStreamIds: string[],
    names: Map<string, PersonName>,
    substeps: WorkspaceAgentSubstep[]
  ): Promise<WorkspaceAgentResult> {
    const { configResolver, embeddingService } = this.deps
    const { workspaceId, query, conversationHistory } = input

    const memoReaders: MemoReaders = {
      viewerUserId: resolveMemoViewer(accessSpec),
      audiences: [memoAudienceForSpec(accessSpec)],
    }

    const config = (await configResolver.resolve(COMPONENT_PATHS.COMPANION_RESEARCHER)) as ResearcherConfig

    const conversation = conversationLines(conversationHistory, names)
    const asker = names.get(input.invokingUserId)
    const contextSummary = buildContextSummary(conversation, asker)
    const excludedMessageIds = new Set(conversationHistory.map((message) => message.id))

    let allMemos: EnrichedMemoResult[] = []
    let allMessages: EnrichedMessageResult[] = []
    let allAttachments: EnrichedAttachmentResult[] = []

    this.emitSubstep(substeps, "Planning queries…", input.onSubstep)

    const preExec = this.checkAbortOrDeadline(input)
    if (preExec) {
      return this.buildPartialResult(
        allMemos,
        allMessages,
        allAttachments,
        workspaceId,
        input.timezone,
        substeps,
        preExec
      )
    }

    const baselineQueries = buildBaselineQueries(query)

    const baselinePromise =
      baselineQueries.length > 0
        ? this.executeQueries(
            pool,
            baselineQueries,
            workspaceId,
            accessibleStreamIds,
            roomStreamIds,
            embeddingService,
            memoReaders,
            true,
            excludedMessageIds
          )
        : Promise.resolve({ memos: [], messages: [], attachments: [] })

    const planPromise = this.planRetrieval({
      contextSummary,
      config,
      workspaceId,
      query,
      signal: input.signal,
      deadlineAt: input.deadlineAt,
    })

    const [baselineResults, plan] = await Promise.all([baselinePromise, planPromise])

    allMemos = mergeMemoResults(allMemos, baselineResults.memos)
    allMessages = mergeMessageResults(allMessages, baselineResults.messages)
    allAttachments = mergeAttachmentResults(allAttachments, baselineResults.attachments)
    const baselineKeys = new Set(baselineQueries.map(queryKey))

    const postPlan = this.checkAbortOrDeadline(input)
    if (postPlan) {
      return this.buildPartialResult(
        allMemos,
        allMessages,
        allAttachments,
        workspaceId,
        input.timezone,
        substeps,
        postPlan
      )
    }

    const plannerOnlyDeduped = dedupeQueries(plan.queries.filter((q) => !baselineKeys.has(queryKey(q)))).slice(
      0,
      WORKSPACE_AGENT_MAX_PLANNED_QUERIES
    )

    if (baselineQueries.length === 0 && plan.queries.length === 0 && plan.people.length === 0) {
      logger.debug({ query, reasoning: plan.reasoning }, "Workspace agent could not generate any queries")
      return this.emptyResult(substeps)
    }

    if (plannerOnlyDeduped.length > 0) {
      this.emitSubstep(
        substeps,
        `Searching with ${plannerOnlyDeduped.length} planned ${plannerOnlyDeduped.length === 1 ? "query" : "queries"}…`,
        input.onSubstep
      )
    }
    const references = [...new Set(plan.people)].slice(0, PEOPLE_MAX_REFERENCES)
    if (references.length > 0) {
      this.emitSubstep(substeps, `Identifying ${references.join(", ")}…`, input.onSubstep)
    }

    const searchFor = (queries: SearchQuery[]) =>
      this.executeQueries(
        pool,
        queries,
        workspaceId,
        accessibleStreamIds,
        roomStreamIds,
        embeddingService,
        memoReaders,
        true,
        excludedMessageIds
      )
    const [plannerResults, { people, authorResults }] = await Promise.all([
      searchFor(plannerOnlyDeduped),
      this.resolvePeople(pool, input, accessSpec, references, asker, conversation, roomStreamIds).then(
        async (people) => ({
          people,
          authorResults: await searchFor(authorQueries(query, people)),
        })
      ),
    ])
    for (const results of [plannerResults, authorResults]) {
      allMemos = mergeMemoResults(allMemos, results.memos)
      allMessages = mergeMessageResults(allMessages, results.messages)
      allAttachments = mergeAttachmentResults(allAttachments, results.attachments)
    }

    const postSearch = this.checkAbortOrDeadline(input)
    if (postSearch) {
      return this.buildPartialResult(
        allMemos,
        allMessages,
        allAttachments,
        workspaceId,
        input.timezone,
        substeps,
        postSearch,
        people
      )
    }

    allMessages = mergeMessageResults(
      allMessages,
      await this.findMemoSources(pool, allMemos, workspaceId, accessibleStreamIds, roomStreamIds, excludedMessageIds)
    )

    logger.info(
      {
        query,
        memoCount: allMemos.length,
        messageCount: allMessages.length,
        attachmentCount: allAttachments.length,
        accessSpecType: accessSpec.type,
        people: people.map((person) => person.status),
      },
      "Workspace agent completed"
    )

    return this.buildFinalResult(
      allMemos,
      allMessages,
      allAttachments,
      workspaceId,
      input.timezone,
      substeps,
      false,
      people
    )
  }

  private emitSubstep(
    substeps: WorkspaceAgentSubstep[],
    text: string,
    onSubstep: ((text: string) => void) | undefined
  ): void {
    substeps.push({ text, at: new Date().toISOString() })
    try {
      onSubstep?.(text)
    } catch (err) {
      logger.warn({ err, text }, "onSubstep callback threw; swallowing")
    }
  }

  private checkAbortOrDeadline(input: WorkspaceAgentInput): WorkspaceAgentPartialReason | undefined {
    if (input.signal?.aborted) return "user_abort"
    if (input.deadlineAt !== undefined && Date.now() >= input.deadlineAt) return "timeout"
    return undefined
  }

  private makePerCallSignal(
    params: { signal: AbortSignal | undefined; deadlineAt: number | undefined },
    perCallMs: number
  ): { signal: AbortSignal; cleanup: () => void } {
    const { signal: parentSignal, deadlineAt } = params
    const remainingBudget = deadlineAt !== undefined ? Math.max(0, deadlineAt - Date.now()) : Infinity
    return composeAbortSignal({
      parent: parentSignal,
      timeoutMs: Math.min(perCallMs, remainingBudget),
      timeoutReason: "per-call timeout",
    })
  }

  private buildFinalResult(
    memos: EnrichedMemoResult[],
    messages: EnrichedMessageResult[],
    attachments: EnrichedAttachmentResult[],
    workspaceId: string,
    timezone: string | undefined,
    substeps: WorkspaceAgentSubstep[],
    partial: boolean,
    people: PersonResolution[]
  ): WorkspaceAgentResult {
    const sources = this.buildSources(memos, messages, attachments, workspaceId)
    const retrievedContext = joinContext(
      formatRetrievedContext(memos, messages, attachments, workspaceId, timezone),
      people
    )
    return {
      retrievedContext,
      sources,
      memos,
      messages,
      attachments,
      substeps,
      ...(partial ? { partial: true } : {}),
    }
  }

  private buildPartialResult(
    memos: EnrichedMemoResult[],
    messages: EnrichedMessageResult[],
    attachments: EnrichedAttachmentResult[],
    workspaceId: string,
    timezone: string | undefined,
    substeps: WorkspaceAgentSubstep[],
    reason: WorkspaceAgentPartialReason,
    people: PersonResolution[] = []
  ): WorkspaceAgentResult {
    const stopText =
      reason === "user_abort"
        ? "Stopped on user request. Returning partial results…"
        : "Deadline reached. Returning partial results…"
    substeps.push({ text: stopText, at: new Date().toISOString() })

    const sources = this.buildSources(memos, messages, attachments, workspaceId)
    const retrievedContext = joinContext(
      formatRetrievedContext(memos, messages, attachments, workspaceId, timezone),
      people
    )

    logger.info(
      {
        reason,
        memoCount: memos.length,
        messageCount: messages.length,
        attachmentCount: attachments.length,
      },
      "Workspace agent returning partial result"
    )

    return {
      retrievedContext,
      sources,
      memos,
      messages,
      attachments,
      substeps,
      partial: true,
      partialReason: reason,
    }
  }

  private async planRetrieval(params: {
    contextSummary: string
    config: ResearcherConfig
    workspaceId: string
    query: string
    signal: AbortSignal | undefined
    deadlineAt: number | undefined
  }): Promise<z.infer<typeof retrievalPlanSchema>> {
    const { ai } = this.deps
    const { contextSummary, config, workspaceId, query, signal, deadlineAt } = params

    const perCall = this.makePerCallSignal({ signal, deadlineAt }, WORKSPACE_AGENT_PLANNER_TIMEOUT_MS)
    try {
      const { value } = await ai.generateObject({
        model: config.modelId,
        schema: retrievalPlanSchema,
        messages: [
          { role: "system", content: WORKSPACE_AGENT_SYSTEM_PROMPT },
          {
            role: "user",
            content: `Plan the searches for this query.

## Query
${query}

${contextSummary}

Respond with:
- reasoning: the directions you chose and why
- queries: the search queries, each with target, type, and query text
- people: every person the answer depends on, as the query or the conversation refers to them ("Kate", "my manager", "me", "she"). Include the asker when they refer to themselves. Leave out the assistant. Empty when the query is about no one in particular.`,
          },
        ],
        temperature: config.temperature,
        abortSignal: perCall.signal,
        telemetry: { functionId: "ws-plan", metadata: { query } },
        context: { workspaceId, origin: "system" },
      })

      return value
    } catch (error) {
      if (isAbortError(error)) {
        logger.debug({ query }, "Workspace planner aborted; returning empty plan")
        return { reasoning: "Aborted", queries: [], people: [] }
      }
      logger.warn({ error }, "Workspace agent retrieval planning failed, falling back to baseline")
      return { reasoning: "Planning failed", queries: [], people: [] }
    } finally {
      perCall.cleanup()
    }
  }

  private async executeQueries(
    pool: Pool,
    queries: SearchQuery[],
    workspaceId: string,
    accessibleStreamIds: string[],
    roomStreamIds: string[],
    embeddingService: EmbeddingServiceLike,
    memoReaders: MemoReaders,
    includeSurroundingContext: boolean,
    excludedMessageIds: Set<string>
  ): Promise<{
    memos: EnrichedMemoResult[]
    messages: EnrichedMessageResult[]
    attachments: EnrichedAttachmentResult[]
  }> {
    const results = await Promise.all(
      queries.map(async (query) => {
        if (query.target === "memos") {
          const memoResults = await this.searchMemos(
            pool,
            query,
            workspaceId,
            accessibleStreamIds,
            memoReaders,
            embeddingService
          )
          return {
            type: "memos" as const,
            memos: memoResults,
            messages: [] as EnrichedMessageResult[],
            attachments: [] as EnrichedAttachmentResult[],
            search: {
              target: "memos" as const,
              type: query.type,
              query: query.query,
              resultCount: memoResults.length,
            },
          }
        } else if (query.target === "messages") {
          const messageResults = await this.searchMessages(
            pool,
            query,
            workspaceId,
            accessibleStreamIds,
            roomStreamIds,
            includeSurroundingContext,
            excludedMessageIds
          )
          return {
            type: "messages" as const,
            memos: [] as EnrichedMemoResult[],
            messages: messageResults,
            attachments: [] as EnrichedAttachmentResult[],
            search: {
              target: "messages" as const,
              type: query.type,
              query: query.query,
              resultCount: messageResults.length,
            },
          }
        } else {
          const attachmentResults = await this.searchAttachments(pool, query, workspaceId, accessibleStreamIds)
          return {
            type: "attachments" as const,
            memos: [] as EnrichedMemoResult[],
            messages: [] as EnrichedMessageResult[],
            attachments: attachmentResults,
            search: {
              target: "attachments" as const,
              type: query.type,
              query: query.query,
              resultCount: attachmentResults.length,
            },
          }
        }
      })
    )

    const memos: EnrichedMemoResult[] = []
    const messages: EnrichedMessageResult[] = []
    const attachments: EnrichedAttachmentResult[] = []
    const searches: Array<{ target: string; type: string; query: string; resultCount: number }> = []

    for (const result of results) {
      memos.push(...result.memos)
      messages.push(...result.messages)
      attachments.push(...result.attachments)
      searches.push(result.search)
    }

    logger.debug(
      {
        queryCount: searches.length,
        searches: searches.map((search) => ({
          target: search.target,
          type: search.type,
          query: search.query,
          resultCount: search.resultCount,
        })),
      },
      "Workspace agent query batch completed"
    )

    return { memos, messages, attachments }
  }

  private async searchMemos(
    pool: Pool,
    query: SearchQuery,
    workspaceId: string,
    accessibleStreamIds: string[],
    memoReaders: MemoReaders,
    embeddingService: EmbeddingServiceLike
  ): Promise<EnrichedMemoResult[]> {
    const filterBase = { streamIds: accessibleStreamIds, ...memoReaders }
    if (query.type === "semantic") {
      try {
        const embedding = await embeddingService.embed(query.query, {
          workspaceId,
          functionId: "ws-memo-embed",
        })
        const intent = classifyMemoQueryIntent(query.query)
        const hybridResults = await MemoRepository.hybridSearch(pool, threaMemoryQueries, {
          workspaceId,
          query: query.query,
          embedding,
          filters: filterBase,
          limit: WORKSPACE_AGENT_MAX_RESULTS_PER_SEARCH,
          keywordWeight: intent.keywordWeight,
          semanticWeight: intent.semanticWeight,
          applyStructuralBoost: intent.intent !== "temporal",
        })
        const results =
          hybridResults.length > 0
            ? hybridResults
            : await MemoRepository.fullTextSearch(pool, threaMemoryQueries, {
                workspaceId,
                query: query.query,
                filters: filterBase,
                limit: WORKSPACE_AGENT_MAX_RESULTS_PER_SEARCH,
              })

        return results.map((r) => ({
          memo: r.memo,
          distance: r.distance,
          sourceStream: r.sourceStream,
        }))
      } catch (error) {
        logger.warn({ error, query: query.query }, "Memo hybrid search failed; falling back to full-text")
        try {
          const fallback = await MemoRepository.fullTextSearch(pool, threaMemoryQueries, {
            workspaceId,
            query: query.query,
            filters: filterBase,
            limit: WORKSPACE_AGENT_MAX_RESULTS_PER_SEARCH,
          })
          return fallback.map((r) => ({
            memo: r.memo,
            distance: r.distance,
            sourceStream: r.sourceStream,
          }))
        } catch (fallbackError) {
          logger.warn({ fallbackError, query: query.query }, "Memo full-text fallback failed")
          return []
        }
      }
    }

    try {
      const results = await MemoRepository.exactSearch(pool, threaMemoryQueries, {
        workspaceId,
        query: query.query,
        filters: filterBase,
        limit: WORKSPACE_AGENT_MAX_RESULTS_PER_SEARCH,
      })

      return results.map((r) => ({
        memo: r.memo,
        distance: r.distance,
        sourceStream: r.sourceStream,
      }))
    } catch (error) {
      logger.warn({ error, query: query.query }, "Memo full-text search failed")
      return []
    }
  }

  private async searchMessages(
    pool: Pool,
    query: SearchQuery,
    workspaceId: string,
    accessibleStreamIds: string[],
    roomStreamIds: string[],
    includeSurroundingContext: boolean,
    excludedMessageIds: Set<string>
  ): Promise<EnrichedMessageResult[]> {
    const { embeddingService } = this.deps

    const searchQuery = query.type === "exact" ? `"${query.query}"` : query.query

    try {
      let embedding: number[] = []
      if (searchQuery.trim()) {
        try {
          embedding = await embeddingService.embed(searchQuery, {
            workspaceId,
            functionId: "ws-msg-embed",
          })
        } catch (error) {
          logger.warn({ error }, "Failed to generate embedding, falling back to keyword-only search")
        }
      }

      return await withTransaction(pool, async (client) => {
        const filters = query.authorId ? { authorId: query.authorId } : {}
        const normalizedQuery = searchQuery.trim()
        const hasQuery = normalizedQuery.length > 0
        const hasEmbedding = embedding.length > 0
        const search = async (streamIds: string[], limit: number, skip: Set<string>) => {
          const params = { workspaceId, query: normalizedQuery, streamIds, filters, limit: limit + skip.size }
          const primary =
            hasQuery && hasEmbedding
              ? await MessageSearchRepository.hybridSearch(client, {
                  ...params,
                  embedding,
                  ...hybridWeightsForQuery(normalizedQuery),
                })
              : await MessageSearchRepository.fullTextSearch(client, params)
          const results =
            hasQuery && hasEmbedding && primary.length === 0
              ? await MessageSearchRepository.fullTextSearch(client, params)
              : primary
          return results.filter((result) => !skip.has(result.id)).slice(0, limit)
        }

        const workspaceResults = await search(
          accessibleStreamIds,
          WORKSPACE_AGENT_MAX_RESULTS_PER_SEARCH,
          excludedMessageIds
        )
        const roomResults =
          roomStreamIds.length > 0
            ? await search(
                roomStreamIds,
                WORKSPACE_AGENT_MAX_ROOM_RESULTS_PER_SEARCH,
                new Set([...excludedMessageIds, ...workspaceResults.map((result) => result.id)])
              )
            : []

        const filteredSearchResults = [...workspaceResults, ...roomResults]
        const rawResults: RawMessageSearchResult[] = [...filteredSearchResults]
        if (includeSurroundingContext && filteredSearchResults.length > 0) {
          const surroundingBatches = await Promise.all(
            filteredSearchResults
              .slice(0, 3)
              .map((result) => MessageRepository.findSurrounding(client, workspaceId, result.id, result.streamId, 1, 1))
          )
          rawResults.push(...surroundingBatches.flat().map(messageAsSearchResult))

          const hitStreams = await StreamRepository.findByIds(client, workspaceId, [
            ...new Set(filteredSearchResults.map((result) => result.streamId)),
          ])
          const rootMessageIds = hitStreams.flatMap((stream) =>
            stream.type === StreamTypes.THREAD && stream.parentAnchorId ? [stream.parentAnchorId] : []
          )
          if (rootMessageIds.length > 0) {
            const roots = await MessageRepository.findByIdsInStreams(
              client,
              workspaceId,
              rootMessageIds,
              accessibleStreamIds
            )
            rawResults.push(...[...roots.values()].map(messageAsSearchResult))
          }
        }

        const dedupedResultsById = new Map<string, (typeof rawResults)[number]>()
        for (const result of rawResults) {
          if (excludedMessageIds.has(result.id)) {
            continue
          }
          if (!dedupedResultsById.has(result.id)) {
            dedupedResultsById.set(result.id, result)
          }
        }

        const enriched = await enrichMessageSearchResults(client, workspaceId, [...dedupedResultsById.values()])
        const room = new Set(roomStreamIds)
        for (const e of enriched) {
          if (room.has(e.streamId)) e.inCurrentRoom = true
        }

        if (enriched.length > 0) {
          const seedMessageMap = await MessageRepository.findByIdsInStreams(
            client,
            workspaceId,
            enriched.map((e) => e.id),
            accessibleStreamIds
          )
          if (seedMessageMap.size > 0) {
            const { resolved, authorNames, pinnedVersions } = await resolveQuoteReplies(client, workspaceId, {
              seedMessages: [...seedMessageMap.values()],
              accessibleStreamIds: new Set(accessibleStreamIds),
            })
            if (resolved.size > 0) {
              const quoteStreamIds = [...new Set([...resolved.values()].map((m) => m.streamId))]
              for (const e of enriched) {
                const seed = seedMessageMap.get(e.id)
                if (!seed) continue
                const rendered = renderMessageWithQuoteContext(
                  seed,
                  resolved,
                  authorNames,
                  0,
                  DEFAULT_MAX_QUOTE_DEPTH,
                  pinnedVersions
                )
                const appended = extractAppendedQuoteContext(rendered, seed.contentMarkdown)
                if (appended.length > 0) {
                  e.quoteContext = appended
                  e.quoteStreamIds = quoteStreamIds
                }
              }
            }
          }
        }

        return enriched
      })
    } catch (error) {
      logger.warn({ error, query: query.query }, "Message search failed")
      return []
    }
  }

  private async findMemoSources(
    pool: Pool,
    memos: EnrichedMemoResult[],
    workspaceId: string,
    accessibleStreamIds: string[],
    roomStreamIds: string[],
    excludedMessageIds: Set<string>
  ): Promise<EnrichedMessageResult[]> {
    const sourceIds = memos.flatMap(({ memo }) =>
      memo.sourceMessageIds
        .filter((id) => !excludedMessageIds.has(id))
        .sort()
        .slice(-WORKSPACE_AGENT_MAX_SOURCES_PER_MEMO)
    )
    if (sourceIds.length === 0) return []

    try {
      const sources = await MessageRepository.findByIdsInStreams(
        pool,
        workspaceId,
        [...new Set(sourceIds)],
        accessibleStreamIds
      )
      const enriched = await enrichMessageSearchResults(
        pool,
        workspaceId,
        [...sources.values()].map(messageAsSearchResult)
      )
      const room = new Set(roomStreamIds)
      for (const e of enriched) {
        if (room.has(e.streamId)) e.inCurrentRoom = true
      }
      return enriched
    } catch (error) {
      logger.warn({ error, memoCount: memos.length }, "Memo source lookup failed")
      return []
    }
  }

  private async searchAttachments(
    pool: Pool,
    query: SearchQuery,
    workspaceId: string,
    accessibleStreamIds: string[]
  ): Promise<EnrichedAttachmentResult[]> {
    try {
      const results = await AttachmentRepository.searchWithExtractions(pool, {
        workspaceId,
        streamIds: accessibleStreamIds,
        query: query.query,
        limit: WORKSPACE_AGENT_MAX_RESULTS_PER_SEARCH,
      })

      return results.map((r) => ({
        id: r.id,
        filename: r.filename,
        mimeType: r.mimeType,
        streamId: r.streamId,
        contentType: r.extraction?.contentType ?? null,
        summary: r.extraction?.summary ?? null,
        createdAt: r.createdAt,
      }))
    } catch (error) {
      logger.warn({ error, query: query.query }, "Attachment search failed")
      return []
    }
  }

  private buildSources(
    memos: EnrichedMemoResult[],
    messages: EnrichedMessageResult[],
    attachments: EnrichedAttachmentResult[],
    workspaceId: string
  ): WorkspaceSourceItem[] {
    const sources: WorkspaceSourceItem[] = []

    for (const { memo, sourceStream } of memos) {
      sources.push({
        type: "workspace",
        traceType: "workspace_memo",
        title: memo.title,
        url: workspaceMemoUrl(workspaceId, memo.id),
        snippet: truncateCodePoints(memo.abstract, 200),
        memoId: memo.id,
        streamId: sourceStream?.id,
        streamName: sourceStream?.name ?? sourceStream?.type,
        authoredByKind: memo.authoredByKind,
      })
    }

    for (const msg of messages) {
      sources.push({
        type: "workspace",
        traceType: "workspace_message",
        title: `${msg.authorName} in ${msg.streamName}`,
        url: workspaceMessageUrl(workspaceId, msg.streamId, msg.id),
        snippet: truncateCodePoints(msg.content, 200),
        streamId: msg.streamId,
        streamName: msg.streamName,
        messageId: msg.id,
        authorName: msg.authorName,
      })
    }

    for (const att of attachments) {
      sources.push({
        type: "workspace",
        traceType: "workspace",
        title: att.filename,
        url: att.streamId ? workspaceStreamUrl(workspaceId, att.streamId) : workspaceHomeUrl(workspaceId),
        snippet: att.summary != null ? truncateCodePoints(att.summary, 200) : undefined,
        streamId: att.streamId ?? undefined,
      })
    }

    return sources
  }

  private async resolvePeople(
    pool: Pool,
    input: WorkspaceAgentInput,
    accessSpec: AgentAccessSpec,
    references: string[],
    asker: PersonName | undefined,
    conversation: { author: string; text: string }[],
    roomStreamIds: string[]
  ): Promise<PersonResolution[]> {
    if (!asker || references.length === 0) return []
    const { workspaceId, invokingUserId } = input
    const unresolved = (): PersonResolution[] => references.map((reference) => ({ reference, status: "unresolved" }))
    try {
      const roster = await UserRepository.listByCircle(pool, workspaceId, {
        askerId: invokingUserId,
        roomStreamIds,
        scope: { viewer: resolvePeopleViewer(accessSpec, input.streamId), purpose: PeoplePurposes.VISIBLE },
        limit: PEOPLE_ROSTER_LIMIT,
      })
      if (roster.length === PEOPLE_ROSTER_LIMIT) {
        logger.info({ workspaceId, references }, "Workspace agent people roster truncated; farthest people left out")
      }
      const resolutions = await this.deps.peopleResolver.resolve({
        workspaceId,
        userId: invokingUserId,
        asker: { id: invokingUserId, ...asker },
        conversation,
        query: input.query,
        references,
        roster,
        signal: input.signal,
      })
      if (!resolutions) {
        logger.info({ workspaceId, references }, "People resolver unavailable; references left unresolved")
        return unresolved()
      }
      return resolutions
    } catch (error) {
      if (error instanceof AISpendDeniedError) throw error
      if (isAbortError(error)) return []
      logger.warn({ error, workspaceId }, "Workspace agent people resolution failed")
      return unresolved()
    }
  }

  private emptyResult(substeps: WorkspaceAgentSubstep[] = []): WorkspaceAgentResult {
    return {
      retrievedContext: null,
      sources: [],
      memos: [],
      messages: [],
      attachments: [],
      substeps,
    }
  }
}

function queryKey(q: SearchQuery): string {
  return `${q.target}|${q.type}|${q.query.toLowerCase().trim()}|${q.authorId ?? ""}`
}

function conversationLines(
  conversationHistory: Message[],
  names: Map<string, PersonName>
): { author: string; text: string }[] {
  return conversationHistory.slice(-5).map((message) => ({
    author: names.get(message.authorId)?.name ?? message.authorType,
    text: message.contentMarkdown,
  }))
}

function buildContextSummary(conversation: { author: string; text: string }[], asker: PersonName | undefined): string {
  const historyText = conversation.map((line) => `${line.author}: ${line.text}`).join("\n")
  const askedBy = asker ? `## Asked by\n${asker.name} (@${asker.slug})\n\n` : ""
  return `${askedBy}## Recent Conversation
${historyText || "No recent messages."}`
}

function authorQueries(query: string, people: PersonResolution[]): SearchQuery[] {
  const authorIds = [
    ...new Set(people.flatMap((resolution) => (resolution.status === "resolved" ? [resolution.person.id] : []))),
  ]
  return authorIds
    .slice(0, PEOPLE_MAX_AUTHOR_SEARCHES)
    .map((authorId) => ({ target: "messages", type: "semantic", query, authorId }))
}

function joinContext(retrieved: string | null, people: PersonResolution[]): string | null {
  const sections = [retrieved, formatPeopleSection(people)].filter((section) => section !== null)
  return sections.length > 0 ? sections.join("\n\n") : null
}

function dedupeQueries(queries: SearchQuery[]): SearchQuery[] {
  const seen = new Set<string>()
  const out: SearchQuery[] = []
  for (const q of queries) {
    const k = queryKey(q)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(q)
  }
  return out
}
