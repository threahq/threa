import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { startMemoryTestApp, type MemoryTestApp } from "../app"

describe("memo query API contract", () => {
  let app: MemoryTestApp
  let workspaceId: string
  let integrationKey: string
  let personalKey: string

  beforeAll(async () => {
    app = await startMemoryTestApp("query")
    ;({ workspaceId, integrationKey } = await app.createWorkspace())
    const userId = await app.seedUser({ workspaceId, name: "Synthetic Ada" })
    personalKey = await app.personalKeyFor(workspaceId, userId)
  })

  afterAll(async () => {
    await app?.stop()
  })

  const errorOf = (response: { status: number; body: { code?: string } }) => ({
    status: response.status,
    code: response.body.code,
  })

  test("rejects malformed input, the streams filter, unknown memos and the wrong key or workspace", async () => {
    const other = await app.createWorkspace()
    expect({
      badLimit: errorOf(await app.query(personalKey, "POST", workspaceId, "/memos/search", { limit: 0 })),
      emptyRecall: errorOf(await app.query(personalKey, "POST", workspaceId, "/memos/recall", { query: "  " })),
      streamsFilter: errorOf(
        await app.query(personalKey, "POST", workspaceId, "/memos/search", { streams: ["stream_synthetic"] })
      ),
      unknownMemo: errorOf(await app.query(personalKey, "GET", workspaceId, "/memos/memo_synthetic")),
      integrationKey: errorOf(await app.query(integrationKey, "POST", workspaceId, "/memos/search", {})),
      otherWorkspace: errorOf(await app.query(personalKey, "POST", other.workspaceId, "/memos/search", {})),
    }).toEqual({
      badLimit: { status: 400, code: "VALIDATION_ERROR" },
      emptyRecall: { status: 400, code: "VALIDATION_ERROR" },
      streamsFilter: { status: 400, code: "UNSUPPORTED_FILTER" },
      unknownMemo: { status: 404, code: "NOT_FOUND" },
      integrationKey: { status: 403, code: "FORBIDDEN" },
      otherWorkspace: { status: 403, code: "FORBIDDEN" },
    })
  })

  test("a user who can read no stream gets empty search and no recall candidates", async () => {
    const search = await app.query(personalKey, "POST", workspaceId, "/memos/search", { query: "anything" })
    const recall = await app.query(personalKey, "POST", workspaceId, "/memos/recall", { query: "anything" })
    expect({ search: search.body, recall: recall.body }).toEqual({
      search: { data: [] },
      recall: { data: [], outcome: "no_candidates" },
    })
  })
})

describe("memo query rate limit", () => {
  let app: MemoryTestApp

  beforeAll(async () => {
    app = await startMemoryTestApp("query-limit", { queryRateLimitMax: 2 })
  })

  afterAll(async () => {
    await app?.stop()
  })

  test("the third query in a window from one person is 429, across their keys; another person keeps their own budget", async () => {
    const { workspaceId } = await app.createWorkspace()
    const adaId = await app.seedUser({ workspaceId, name: "Synthetic Ada" })
    const ada = await app.personalKeyFor(workspaceId, adaId)
    const adaSecondKey = await app.personalKeyFor(workspaceId, adaId)
    const bea = await app.personalKeyFor(workspaceId, await app.seedUser({ workspaceId, name: "Synthetic Bea" }))
    const search = (key: string) => app.query(key, "POST", workspaceId, "/memos/search", { query: "anything" })
    const statusOf = async (key: string) => (await search(key)).status

    const adaStatuses = [await statusOf(ada), await statusOf(ada)]
    const limited = await search(adaSecondKey)
    const beaStatus = await statusOf(bea)

    expect({ adaStatuses, limited, beaStatus }).toEqual({
      adaStatuses: [200, 200],
      limited: { status: 429, body: { error: "Rate limit exceeded", limit: 2, windowMs: 60_000 } },
      beaStatus: 200,
    })
  })
})
