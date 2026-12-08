import type { RelevanceScorerLike } from "../memos/relevance-scorer"
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"

import type { EmbeddingServiceLike } from "../memos/embedding-service"
import { openStreamGate } from "../open-host"
import { MessageSearchRepository, type SearchResult } from "./repository"
import { SearchService, fuseRankedLists, type MemoSearchLike } from "./service"
import { SEARCH_RELEVANCE_FLOOR, SEARCH_SCORE_CANDIDATE_POOL } from "./config"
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
})

describe("SearchService deep mode", () => {
  afterEach(() => {
    pool.query.mockClear()
    mock.restore()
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

  test("an unscored list keeps fusion order instead of collapsing (INV-11)", async () => {
    spyOn(MessageSearchRepository, "hybridSearch").mockResolvedValue([fakeResult("a"), fakeResult("b")])
    spyOn(MessageSearchRepository, "conversationSearch").mockResolvedValue([])

    const { results } = await runSearch(scoringService(async () => null))

    expect(results.map((r) => r.id)).toEqual(["a", "b"])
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

  test("should keep the full list and report the refine as not applied when the refiner fails open", async () => {
    stubLegs()
    const service = makeService({ embeddingService: embedding, refiner: { refine: async () => null } })

    const response = await service.searchClusters({ ...base, refine: ["only decisions"] })

    expect(response.clusters.map((cluster) => cluster.streamId)).toEqual(["stream_1", "stream_2", "stream_3"])
    expect(response.refine).toEqual({ applied: false, note: null })
  })
})
