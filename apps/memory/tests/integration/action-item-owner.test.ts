import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { AI, ConfigResolver } from "@threahq/agent-runtime"
import {
  Memorizer,
  MemoService,
  StubMemoClassifier,
  memoRecallSchema,
  memoSearchResultSchema,
  type WireMemoSearchResult,
} from "@threahq/memory"
import type { IngestOpResult } from "@threahq/types"
import { createStubAIParts } from "../../src/main-deps"
import { startMemoryTestApp, type MemoryTestApp } from "../app"
import { author, container, members, message } from "../ingest-ops"

const ADA = "U0SYNTHA1"
const BEA = "U0SYNTHB2"
const REMO = "U0SYNTHR3"
const PUBLIC = "C0SYNTH01"
const PRIVATE = "C0SYNTH02"

const QUIET_GATES_PASSED_MS = 2 * 60 * 60 * 1000
const DUE = "2026-03-13T23:59:59+01:00"

const adaContract = message(PUBLIC, 10, ADA, "Synthetic Ada sends the signed vendor contract")
const remoBuild = message(PUBLIC, 20, REMO, "Synthetic Remo ships the partner build")
const adaBudget = message(PRIVATE, 30, ADA, "Synthetic Ada drafts the offsite budget")

/**
 * The production memorizer behind a model that makes every conversation an action item owed by the first
 * participant the prompt lists, so the owner is whatever id the service put in that list.
 */
function ownerNamingAI(): AI {
  const generateObject = async (params: { messages: { content: string }[] }) => {
    const prompt = params.messages[1]?.content ?? ""
    const owner = /## Participants\n- (.+) \(id: (usr_\w+)\)/.exec(prompt)
    return {
      value: {
        memos: [
          {
            title: `Owed by ${owner?.[1] ?? "nobody"}`,
            abstract: "Synthetic owed work",
            knowledgeType: "action_item",
            keyPoints: [],
            tags: [],
            sourceMessageIds: [],
            supersedesMemoIds: null,
            ownerUserId: owner?.[2] ?? null,
            dueAt: DUE,
          },
        ],
        retiresMemoIds: null,
      },
    }
  }
  return { generateObject } as unknown as AI
}

const recordIdOf = (result: IngestOpResult | undefined) => (result?.status === "applied" ? result.recordId : null)

describe("action item owner through the memory service", () => {
  let app: MemoryTestApp
  let workspaceId: string
  let ids: { ada: string; bea: string; remo: string }
  let keys: { ada: string; bea: string }

  const search = async (personalKey: string, body: Record<string, unknown>) => {
    const { status, body: response } = await app.query<{ data: WireMemoSearchResult[] }>(
      personalKey,
      "POST",
      workspaceId,
      "/memos/search",
      body
    )
    expect(status).toBe(200)
    return response.data
  }
  const owned = (results: WireMemoSearchResult[]) =>
    results.map(({ memo }) => ({ title: memo.title, ownerUserId: memo.ownerUserId, dueAt: memo.dueAt })).toSorted()

  beforeAll(async () => {
    app = await startMemoryTestApp("owner", {
      now: () => new Date(Date.now() + QUIET_GATES_PASSED_MS),
      ai: createStubAIParts({
        createMemoService: (base) =>
          new MemoService({
            ...base,
            classifier: new StubMemoClassifier(),
            memorizer: new Memorizer(
              ownerNamingAI(),
              { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
              base.messageFormatter
            ),
          }),
      }),
    })
    let integrationKey: string
    ;({ workspaceId, integrationKey } = await app.createWorkspace())

    const { body } = await app.ingest(integrationKey, [
      author(ADA, "Synthetic Ada"),
      author(BEA, "Synthetic Bea"),
      author(REMO, "Synthetic Remo", { external: true }),
      container(PUBLIC, "public", { name: "general" }),
      container(PRIVATE, "private", { name: "planning" }),
      adaContract,
      remoBuild,
      adaBudget,
      members(PRIVATE, [BEA]),
    ])
    await app.memory.drain()

    const [ada, bea, remo] = [0, 1, 2].map((index) => recordIdOf(body.results[index])!)
    ids = { ada: ada!, bea: bea!, remo: remo! }
    keys = { ada: await app.personalKeyFor(workspaceId, ids.ada), bea: await app.personalKeyFor(workspaceId, ids.bea) }
  })

  afterAll(async () => {
    await app?.stop()
  })

  test("the owner filter returns only that owner's action items in streams the caller can read", async () => {
    const adaMemo = { title: "Owed by Synthetic Ada", ownerUserId: ids.ada, dueAt: "2026-03-13T22:59:59.000Z" }
    expect({
      adaMine: owned(await search(keys.ada, { ownerUserId: ids.ada })),
      beaForAda: owned(await search(keys.bea, { ownerUserId: ids.ada })),
      everythingBeaReads: (await search(keys.bea, {})).length,
    }).toEqual({ adaMine: [adaMemo], beaForAda: [adaMemo, adaMemo], everythingBeaReads: 3 })
  })

  test("a remote author is a participant and can be named the owner", async () => {
    const results = await search(keys.bea, { ownerUserId: ids.remo })
    expect({
      owned: owned(results),
      wireShape: results.every((result) => memoSearchResultSchema.safeParse(result).success),
    }).toEqual({
      owned: [{ title: "Owed by Synthetic Remo", ownerUserId: ids.remo, dueAt: "2026-03-13T22:59:59.000Z" }],
      wireShape: true,
    })
  })

  test("search, get and recall name each memo's owner next to the id, and name no owner on a memo without one", async () => {
    const [found] = await search(keys.ada, { ownerUserId: ids.ada })
    const { body: detail } = await app.query<{ data: { owner: unknown } }>(
      keys.ada,
      "GET",
      workspaceId,
      `/memos/${found!.memo.id}`
    )
    const { body: recall } = await app.query<{ data: Array<{ ownerUserId: string; owner: unknown }> }>(
      keys.ada,
      "POST",
      workspaceId,
      "/memos/recall",
      { query: "owed work" }
    )
    const ada = { id: ids.ada, name: "Synthetic Ada" }

    expect({
      search: (found as WireMemoSearchResult & { owner: unknown }).owner,
      get: detail.data.owner,
      recall: recall.data.find((memo) => memo.ownerUserId === ids.ada)?.owner,
    }).toEqual({ search: ada, get: ada, recall: ada })
  })

  test("recall carries the owner and due date", async () => {
    const { body } = await app.query(keys.ada, "POST", workspaceId, "/memos/recall", { query: "owed work" })
    expect({
      wireShape: memoRecallSchema.safeParse(body).success,
      owners: body.data.map((memo: { ownerUserId: string; dueAt: string }) => [memo.ownerUserId, memo.dueAt]),
    }).toEqual({
      wireShape: true,
      owners: expect.arrayContaining([[ids.ada, "2026-03-13T22:59:59.000Z"]]),
    })
  })
})
