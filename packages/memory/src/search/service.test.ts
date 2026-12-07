import type { RelevanceScorerLike } from "../memos/relevance-scorer"
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import type { EmbeddingServiceLike } from "../memos/embedding-service"
import { openStreamGate } from "../open-host"
import { MessageSearchRepository, type SearchResult } from "./repository"
import { SearchService, fuseRankedLists, type MemoSearchLike } from "./service"
import { SEARCH_DEEP_CANDIDATE_POOL, SEARCH_RELEVANCE_FLOOR, SEARCH_SCORE_CANDIDATE_POOL } from "./config"
import type { QueryExpanderLike } from "./query-expansion"
import type { SearchRefinerLike, SearchRefineInput } from "./refine"

const pool = {
  query: mock(() => Promise.resolve({ rows: [], rowCount: 0 })),
}

const inertExpander: QueryExpanderLike = { expand: async () => [] }
const unscoringScorer: RelevanceScorerLike = { score: async () => null }

function makeService(
  overrides: {
    embeddingService?: EmbeddingServiceLike
    queryExpander?: QueryExpanderLike
    relevanceScorer?: RelevanceScorerLike
    memoSearch?: MemoSearchLike
    refiner?: SearchRefinerLike
  } = {}
) {
  return new SearchService({
    pool: pool as never,
    embeddingService: overrides.embeddingService ?? { embed: async () => [], embedBatch: async () => [] },
    queryExpander: overrides.queryExpander ?? inertExpander,
    relevanceScorer: overrides.relevanceScorer ?? unscoringScorer,
    memoSearch: overrides.memoSearch ?? { search: async () => [] },
    refiner: overrides.refiner ?? { refine: async () => null },
    streams: openStreamGate,
  })
}

function fakeResult(id: string, overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    id,
    streamId: "stream_1",
    content: `content for ${id}`,
    authorId: "usr_1",
    authorType: "user",
    sequence: 1n,
    replyCount: 0,
    metadata: {},
    editedAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    rank: 0,
    ...overrides,
  }
}

describe("SearchService exact phrase search", () => {
  afterEach(() => {
    pool.query.mockClear()
    mock.restore()
  })

  test("passes the query and every phrase to exact search", async () => {
    const exactSearch = spyOn(MessageSearchRepository, "exactSearch").mockResolvedValue([])
    const service = makeService()

    await service.search({
      workspaceId: "ws_1",
      permissions: { accessibleStreamIds: ["stream_1"] },
      query: "created pr",
      phrases: ["1429", "urgent"],
      exact: true,
    })

    expect(exactSearch).toHaveBeenCalledWith(
      pool,
      expect.objectContaining({ workspaceId: "ws_1", query: "created pr", phrases: ["1429", "urgent"] })
    )
  })

  test("passes phrase-only exact searches through", async () => {
    const exactSearch = spyOn(MessageSearchRepository, "exactSearch").mockResolvedValue([])
    const service = makeService()

    await service.search({
      workspaceId: "ws_1",
      permissions: { accessibleStreamIds: ["stream_1"] },
      query: "",
      phrases: ["1429"],
      exact: true,
    })

    expect(exactSearch).toHaveBeenCalledWith(
      pool,
      expect.objectContaining({ workspaceId: "ws_1", query: "", phrases: ["1429"] })
    )
  })
})

describe("fuseRankedLists", () => {
  test("an id present in two lists outranks one present in a single list at the same position", () => {
    const a = fakeResult("a")
    const b = fakeResult("b")
    const c = fakeResult("c")

    // "a" is rank 1 in both lists; "b" is rank 1 in only the second list.
    const fused = fuseRankedLists(
      [
        [a, c],
        [b, a],
      ],
      60
    )

    expect(fused.map((r) => r.id)).toEqual(["a", "b", "c"])
  })

  test("ties break by newer createdAt", () => {
    const older = fakeResult("older", { createdAt: new Date("2026-01-01T00:00:00Z") })
    const newer = fakeResult("newer", { createdAt: new Date("2026-02-01T00:00:00Z") })

    // Same rank position (index 0) in two disjoint lists -> identical fused score.
    const fused = fuseRankedLists([[older], [newer]], 60)

    expect(fused.map((r) => r.id)).toEqual(["newer", "older"])
  })

  test("keeps the first-seen object per id", () => {
    const first = fakeResult("dup", { content: "first" })
    const second = fakeResult("dup", { content: "second" })

    const fused = fuseRankedLists([[first], [second]], 60)

    expect(fused).toHaveLength(1)
    expect(fused[0]).toBe(first)
  })
})

describe("SearchService deep mode", () => {
  afterEach(() => {
    pool.query.mockClear()
    mock.restore()
  })

  test("calls hybridSearch once per query (original + each variant) with the deep candidate pool limit", async () => {
    const hybridSearch = spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue([])
    const embedBatch = mock(async (texts: string[]) => texts.map(() => [0]))
    const expand = mock(async () => ["variant one", "variant two"])
    const service = makeService({
      embeddingService: { embed: async () => [0], embedBatch },
      queryExpander: { expand },
    })

    await service.search({
      workspaceId: "ws_1",
      permissions: { accessibleStreamIds: ["stream_1"] },
      query: "original query",
      deep: true,
    })

    expect(expand).toHaveBeenCalledWith("original query", { workspaceId: "ws_1" })
    expect(embedBatch).toHaveBeenCalledWith(
      ["variant one", "variant two"],
      expect.objectContaining({ workspaceId: "ws_1", functionId: "search-query" })
    )
    expect(hybridSearch).toHaveBeenCalledTimes(3)
    for (const [, params] of hybridSearch.mock.calls) {
      expect((params as { limit: number }).limit).toBe(SEARCH_DEEP_CANDIDATE_POOL)
      expect((params as { workspaceId: string }).workspaceId).toBe("ws_1")
    }
    expect(hybridSearch.mock.calls.map(([, params]) => (params as { query: string }).query)).toEqual([
      "original query",
      "variant one",
      "variant two",
    ])
  })

  test("scores the whole fused pool, not a head window, and shows the scorer the message content", async () => {
    const results = Array.from({ length: SEARCH_SCORE_CANDIDATE_POOL }, (_, i) =>
      fakeResult(`msg_${i}`, { content: `content ${i}` })
    )
    spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue(results)
    const score = mock<RelevanceScorerLike["score"]>(async (_q, candidates) => candidates.map(() => 1))
    const service = makeService({
      embeddingService: { embed: async () => [0], embedBatch: async (texts: string[]) => texts.map(() => [0]) },
      relevanceScorer: { score },
    })

    await service.search({
      workspaceId: "ws_1",
      permissions: { accessibleStreamIds: ["stream_1"] },
      query: "q",
      deep: true,
    })

    expect(score).toHaveBeenCalledTimes(1)
    const candidates = score.mock.calls[0]![1]
    expect(candidates.map((c) => c.abstract)).toEqual(results.map((r) => r.content))
  })

  test("orders the deep result by score and drops what falls below the floor", async () => {
    const results = [fakeResult("a"), fakeResult("b"), fakeResult("c")]
    spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue(results)
    const service = makeService({
      embeddingService: { embed: async () => [0], embedBatch: async (texts: string[]) => texts.map(() => [0]) },
      relevanceScorer: { score: async () => [0.4, 0.9, SEARCH_RELEVANCE_FLOOR - 0.01] },
    })

    const { results: searchResults } = await service.search({
      workspaceId: "ws_1",
      permissions: { accessibleStreamIds: ["stream_1"] },
      query: "q",
      deep: true,
    })

    expect(searchResults.map((r) => r.id)).toEqual(["b", "a"])
  })

  test("the embedding-batch fallback keeps the searcher's identity, so spend stays attributed", async () => {
    spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue([fakeResult("a")])
    spyOn(MessageSearchRepository, "conversationSearch").mockResolvedValue([])
    const score = mock<RelevanceScorerLike["score"]>(async () => null)
    const service = makeService({
      embeddingService: {
        embed: async () => [0],
        embedBatch: async () => {
          throw new Error("embedding provider down")
        },
      },
      queryExpander: { expand: async () => ["variant one"] },
      relevanceScorer: { score },
    })

    await service.search({
      workspaceId: "ws_1",
      permissions: { accessibleStreamIds: ["stream_1"], userId: "usr_1" },
      query: "original query",
      deep: true,
    })

    expect(score.mock.calls[0]?.[2]).toEqual({ workspaceId: "ws_1", userId: "usr_1" })
  })

  test("deep: true with exact: true goes straight to exactSearch and never calls the expander", async () => {
    const exactSearch = spyOn(MessageSearchRepository, "exactSearch").mockResolvedValue([])
    const expand = mock(async () => [])
    const service = makeService({ queryExpander: { expand } })

    await service.search({
      workspaceId: "ws_1",
      permissions: { accessibleStreamIds: ["stream_1"] },
      query: "q",
      deep: true,
      exact: true,
    })

    expect(exactSearch).toHaveBeenCalled()
    expect(expand).not.toHaveBeenCalled()
  })

  test("expander returning [] still runs a single hybrid search and scores it", async () => {
    const results = [fakeResult("a"), fakeResult("b")]
    const hybridSearch = spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue(results)
    const expand = mock(async () => [])
    const score = mock<RelevanceScorerLike["score"]>(async (_q, candidates) => candidates.map(() => 1))
    const service = makeService({
      embeddingService: { embed: async () => [0], embedBatch: async (texts: string[]) => texts.map(() => [0]) },
      queryExpander: { expand },
      relevanceScorer: { score },
    })

    const { results: searchResults } = await service.search({
      workspaceId: "ws_1",
      permissions: { accessibleStreamIds: ["stream_1"] },
      query: "q",
      deep: true,
    })

    expect(hybridSearch).toHaveBeenCalledTimes(1)
    expect(score).toHaveBeenCalledTimes(1)
    expect(searchResults.map((r) => r.id)).toEqual(["a", "b"])
  })
})

describe("SearchService relevance scoring on an ordinary search", () => {
  afterEach(() => {
    pool.query.mockClear()
    mock.restore()
  })

  const scoringService = (score: RelevanceScorerLike["score"]) =>
    makeService({
      embeddingService: { embed: async () => [0], embedBatch: async (texts: string[]) => texts.map(() => [0]) },
      relevanceScorer: { score },
    })

  const runSearch = (service: ReturnType<typeof makeService>, limit?: number) =>
    service.search({
      workspaceId: "ws_1",
      permissions: { accessibleStreamIds: ["stream_1"], userId: "usr_1" },
      query: "deploy rollback",
      ...(limit === undefined ? {} : { limit }),
    })

  test("fetches the scoring pool rather than the caller's limit, and cuts back to it after scoring", async () => {
    const candidates = Array.from({ length: SEARCH_SCORE_CANDIDATE_POOL }, (_, i) => fakeResult(`m${i}`))
    const hybridSearch = spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue(candidates)
    spyOn(MessageSearchRepository, "conversationSearch").mockResolvedValue([])

    const { results } = await runSearch(
      scoringService(async (_q, given) => given.map((_, i) => 1 - i / given.length)),
      5
    )

    expect(hybridSearch.mock.calls[0]?.[1]).toMatchObject({ limit: SEARCH_SCORE_CANDIDATE_POOL })
    expect(results).toHaveLength(5)
  })

  test("orders by score, breaking ties on fusion order", async () => {
    spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue([
      fakeResult("a"),
      fakeResult("b"),
      fakeResult("c"),
    ])
    spyOn(MessageSearchRepository, "conversationSearch").mockResolvedValue([])

    const { results } = await runSearch(scoringService(async () => [0.5, 0.9, 0.5]))

    expect(results.map((r) => r.id)).toEqual(["b", "a", "c"])
  })

  test("drops candidates below the relevance floor, down to none", async () => {
    spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue([
      fakeResult("a"),
      fakeResult("b"),
      fakeResult("c"),
    ])
    spyOn(MessageSearchRepository, "conversationSearch").mockResolvedValue([])
    const below = SEARCH_RELEVANCE_FLOOR - 0.01

    const kept = await runSearch(scoringService(async () => [below, SEARCH_RELEVANCE_FLOOR, below]))
    expect(kept.results.map((r) => r.id)).toEqual(["b"])

    const none = await runSearch(scoringService(async () => [below, below, below]))
    expect(none.results).toEqual([])
  })

  test("an unscored list keeps fusion order instead of collapsing (INV-11)", async () => {
    spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue([fakeResult("a"), fakeResult("b")])
    spyOn(MessageSearchRepository, "conversationSearch").mockResolvedValue([])

    const { results } = await runSearch(scoringService(async () => null))

    expect(results.map((r) => r.id)).toEqual(["a", "b"])
  })
})

describe("SearchService conversation leg", () => {
  afterEach(() => {
    pool.query.mockClear()
    mock.restore()
  })

  test("runs alongside the hybrid message search", async () => {
    const hybridSearch = spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue([])
    const conversationSearch = spyOn(MessageSearchRepository, "conversationSearch").mockResolvedValue([])
    const service = makeService({
      embeddingService: { embed: async () => [0], embedBatch: async (texts: string[]) => texts.map(() => [0]) },
    })

    await service.search({
      workspaceId: "ws_1",
      permissions: { accessibleStreamIds: ["stream_1"] },
      query: "original query",
    })

    expect(hybridSearch).toHaveBeenCalledWith(pool, expect.objectContaining({ workspaceId: "ws_1" }))
    expect(conversationSearch).toHaveBeenCalledTimes(1)
    expect(conversationSearch).toHaveBeenCalledWith(pool, expect.objectContaining({ workspaceId: "ws_1" }))
  })
})

describe("SearchService memo leg", () => {
  afterEach(() => {
    pool.query.mockClear()
    mock.restore()
  })

  const embedding = { embed: async () => [0], embedBatch: async (texts: string[]) => texts.map(() => [0]) }

  test("should search memos with the query, phrases, stream scope and date filters, and fold the hit into a row", async () => {
    spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue([fakeResult("msg_1")])
    spyOn(MessageSearchRepository, "conversationSearch").mockResolvedValue([])
    const conversationsForMessages = spyOn(MessageSearchRepository, "conversationsForMessages").mockResolvedValue(
      new Map()
    )
    const messagesByIds = spyOn(MessageSearchRepository, "messagesByIds").mockResolvedValue([fakeResult("msg_2")])
    const memo = {
      memo: { id: "memo_1", sourceMessageIds: ["msg_1", "msg_2"] },
      distance: 0.1,
      sourceStream: null,
      rootStream: null,
    } as never
    const search = mock(async () => [memo])
    const before = new Date("2026-02-01T00:00:00Z")
    const service = makeService({ embeddingService: embedding, memoSearch: { search } })

    const { memos, clusters } = await service.searchClusters({
      workspaceId: "ws_1",
      permissions: { accessibleStreamIds: ["stream_1"], userId: "usr_1" },
      query: "launch date",
      phrases: ["mid June"],
      filters: { before },
    })

    expect(search).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      permissions: {
        accessibleStreamIds: ["stream_1"],
        userId: "usr_1",
        audiences: [{ kind: "users", userIds: ["usr_1"] }],
      },
      query: "launch date mid June",
      filters: { before, after: undefined },
      limit: 3,
      mode: "fast",
    })
    expect(messagesByIds).toHaveBeenCalledWith(pool, { workspaceId: "ws_1", ids: ["msg_2"], streamIds: ["stream_1"] })
    expect(conversationsForMessages).toHaveBeenCalledWith(
      pool,
      expect.objectContaining({ workspaceId: "ws_1", streamIds: ["stream_1"] })
    )
    expect(memos).toEqual([memo])
    expect(clusters).toEqual([
      expect.objectContaining({ hits: [fakeResult("msg_1")], memoIds: ["memo_1"], matchedVia: ["message", "memory"] }),
    ])
  })

  test("should hand the memo leg the query embedding when no phrase widens the memo query", async () => {
    spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue([])
    spyOn(MessageSearchRepository, "conversationSearch").mockResolvedValue([])
    spyOn(MessageSearchRepository, "conversationsForMessages").mockResolvedValue(new Map())
    spyOn(MessageSearchRepository, "messagesByIds").mockResolvedValue([])
    const search = mock(async () => [])
    const service = makeService({
      embeddingService: { ...embedding, embed: async () => [0.5, 0.5] },
      memoSearch: { search },
    })

    await service.searchClusters({
      workspaceId: "ws_1",
      permissions: { accessibleStreamIds: ["stream_1"], userId: "usr_1" },
      query: " launch date ",
    })

    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        permissions: {
          accessibleStreamIds: ["stream_1"],
          userId: "usr_1",
          audiences: [{ kind: "users", userIds: ["usr_1"] }],
        },
        query: "launch date",
        mode: "fast",
        embedding: [0.5, 0.5],
      })
    )
  })

  test("should reject a memo search without a searching user when the memo leg would run", async () => {
    const hybrid = spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue([])
    const search = mock(async () => [])
    const service = makeService({ embeddingService: embedding, memoSearch: { search } })

    await expect(
      service.searchClusters({
        workspaceId: "ws_1",
        permissions: { accessibleStreamIds: ["stream_1"] },
        query: "launch date",
      })
    ).rejects.toThrow("Memo search requires the searching user")
    expect({ memoSearches: search.mock.calls.length, messageSearches: hybrid.mock.calls.length }).toEqual({
      memoSearches: 0,
      messageSearches: 0,
    })
  })

  test("should skip the memo leg for a from: filter and for plain search", async () => {
    spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue([])
    spyOn(MessageSearchRepository, "conversationSearch").mockResolvedValue([])
    const search = mock(async () => [])
    const service = makeService({ embeddingService: embedding, memoSearch: { search } })
    const base = { workspaceId: "ws_1", permissions: { accessibleStreamIds: ["stream_1"] }, query: "launch date" }

    await service.searchClusters({ ...base, filters: { authorId: "usr_2" } })
    await service.search({ ...base })

    expect(search).not.toHaveBeenCalled()
  })
})

describe("SearchService refine", () => {
  afterEach(() => {
    pool.query.mockClear()
    mock.restore()
  })

  const embedding = { embed: async () => [0], embedBatch: async (texts: string[]) => texts.map(() => [0]) }
  const base = {
    workspaceId: "ws_1",
    permissions: { accessibleStreamIds: ["stream_1"], userId: "usr_1" },
    query: "launch date",
  }

  function stubLegs() {
    spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue([
      fakeResult("msg_1", { streamId: "stream_1" }),
      fakeResult("msg_2", { streamId: "stream_2" }),
      fakeResult("msg_3", { streamId: "stream_3" }),
    ])
    spyOn(MessageSearchRepository, "conversationSearch").mockResolvedValue([])
    spyOn(MessageSearchRepository, "conversationsForMessages").mockResolvedValue(new Map())
    spyOn(MessageSearchRepository, "messagesByIds").mockResolvedValue([])
  }

  test("should keep only the rows the refiner returns, in its order, and narrow results and memos to them", async () => {
    stubLegs()
    const memo = {
      memo: { id: "memo_1", sourceMessageIds: ["msg_2"] },
      distance: 0.1,
      sourceStream: null,
      rootStream: null,
    } as never
    const refine = mock(async (_input: SearchRefineInput) => ({ keep: [2, 0], note: "Dropped the billing thread" }))
    const service = makeService({
      embeddingService: embedding,
      memoSearch: { search: async () => [memo] },
      refiner: { refine },
    })

    const response = await service.searchClusters({ ...base, refine: ["not billing", " "] })

    expect(refine).toHaveBeenCalledWith(
      expect.objectContaining({
        query: "launch date",
        refines: ["not billing"],
        context: { workspaceId: "ws_1", userId: "usr_1" },
      })
    )
    // The memo lifts stream_2's row to the top; the refiner sees rows in that order.
    expect(refine.mock.calls[0]![0].clusters.map((cluster) => cluster.streamId)).toEqual([
      "stream_2",
      "stream_1",
      "stream_3",
    ])
    expect(response).toEqual({
      ...response,
      // Flat results follow the refined row order, not the hybrid rank.
      results: [fakeResult("msg_3", { streamId: "stream_3" }), fakeResult("msg_2", { streamId: "stream_2" })],
      memos: [memo],
      clusters: [
        expect.objectContaining({ streamId: "stream_3" }),
        expect.objectContaining({ streamId: "stream_2", memoIds: ["memo_1"] }),
      ],
      refine: { applied: true, note: "Dropped the billing thread" },
    })
  })

  test("should hand a structured refinement to the refiner beside the prose", async () => {
    stubLegs()
    const refine = mock(async (_input: SearchRefineInput) => ({ keep: [0], note: "" }))
    const service = makeService({ embeddingService: embedding, refiner: { refine } })

    await service.searchClusters({ ...base, refine: [{ kind: "drop", conversationId: "conv_1" }, " ", "newest first"] })

    expect(refine).toHaveBeenCalledWith(
      expect.objectContaining({ refines: [{ kind: "drop", conversationId: "conv_1" }, "newest first"] })
    )
  })

  test("should keep the full list and report the refine as not applied when the refiner fails open", async () => {
    stubLegs()
    const service = makeService({ embeddingService: embedding, refiner: { refine: async () => null } })

    const response = await service.searchClusters({ ...base, refine: ["only decisions"] })

    expect(response.clusters.map((cluster) => cluster.streamId)).toEqual(["stream_1", "stream_2", "stream_3"])
    expect(response.refine).toEqual({ applied: false, note: null })
  })

  test("should not call the refiner without a refine, and report null", async () => {
    stubLegs()
    const refine = mock(async () => ({ keep: [], note: "" }))
    const service = makeService({ embeddingService: embedding, refiner: { refine } })

    const response = await service.searchClusters(base)

    expect(refine).not.toHaveBeenCalled()
    expect(response.refine).toBeNull()
  })
})

describe("SearchService semantic outcome", () => {
  afterEach(() => {
    mock.restore()
  })

  test("should say whether the semantic leg ran and, when it could not, why", async () => {
    spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue([])
    spyOn(MessageSearchRepository, "fullTextSearch").mockResolvedValue([])
    spyOn(MessageSearchRepository, "exactSearch").mockResolvedValue([])
    spyOn(MessageSearchRepository, "conversationSearch").mockResolvedValue([])
    const embeddingThat = (embed: EmbeddingServiceLike["embed"]) =>
      makeService({ embeddingService: { embed, embedBatch: async () => [] } })
    const spent = embeddingThat(async () => {
      throw new AISpendDeniedError({ workspaceId: "ws_1", functionId: "search-query" }, "workspace_limit")
    })
    const failed = embeddingThat(async () => {
      throw new Error("provider down")
    })
    const working = embeddingThat(async () => [0.1])
    const params = { workspaceId: "ws_1", permissions: { accessibleStreamIds: ["stream_1"] }, query: "launch date" }

    const outcomes = {
      applied: (await working.search(params)).semantic,
      spent: (await spent.search(params)).semantic,
      failed: (await failed.search(params)).semantic,
      exact: (await working.search({ ...params, exact: true })).semantic,
      skipped: (await working.search({ ...params, skipEmbedding: true })).semantic,
      empty: (await working.search({ ...params, query: " " })).semantic,
    }

    expect(outcomes).toEqual({
      applied: "applied",
      spent: "ai_budget_spent",
      failed: "embedding_failed",
      exact: "not_requested",
      skipped: "not_requested",
      empty: "not_requested",
    })
  })
})
