import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import { memoDetailSchema, type WireMemoSearchResult } from "@threahq/memory"
import type { IngestOpResult } from "@threahq/types"
import { startMemoryTestApp, type MemoryTestApp } from "../app"
import { at, author, container, edit, members, message, remove } from "../ingest-ops"

const ADA = "U0SYNTHA1"
const BEA = "U0SYNTHB2"
const CY = "U0SYNTHC3"
const PUBLIC = "C0SYNTH01"
const PRIVATE = "C0SYNTH02"

const QUIET_GATES_PASSED_MS = 2 * 60 * 60 * 1000

const publicLaunch = message(PUBLIC, 10, ADA, "Synthetic launch moves to the second week of March")
const publicRetro = message(PUBLIC, 20, BEA, "Synthetic retro happens every other Friday")
const privateBudget = message(PRIVATE, 30, ADA, "Synthetic offsite budget is capped at forty units")
const privateVenue = message(PRIVATE, 40, BEA, "Synthetic venue is the harbour hall")
const privateThreadReply = message(PRIVATE, 50, BEA, "Synthetic catering goes to the second vendor", {
  threadParentExternalId: privateBudget.externalId,
})

const conversation = [
  author(ADA, "Synthetic Ada"),
  author(BEA, "Synthetic Bea"),
  author(CY, "Synthetic Cy"),
  container(PUBLIC, "public", { name: "general" }),
  container(PRIVATE, "private", { name: "planning" }),
  members(PRIVATE, [ADA, BEA]),
  publicLaunch,
  publicRetro,
  privateBudget,
  privateVenue,
  privateThreadReply,
]

const recordIdOf = (result: IngestOpResult | undefined) => (result?.status === "applied" ? result.recordId : null)

describe("ingest to memo, end to end", () => {
  let app: MemoryTestApp
  let workspaceId: string
  let integrationKey: string
  let keys: { ada: string; bea: string; cy: string }

  const titlesOf = (results: WireMemoSearchResult[]) => results.map((result) => result.memo.title).toSorted()
  const listAll = async (personalKey: string) => {
    const { status, body } = await app.query<{ data: WireMemoSearchResult[] }>(
      personalKey,
      "POST",
      workspaceId,
      "/memos/search",
      { query: "" }
    )
    expect(status).toBe(200)
    return body.data
  }
  const memoByTitle = async (personalKey: string, title: string) =>
    (await listAll(personalKey)).find((result) => result.memo.title === title)!.memo
  const memoRows = async () =>
    (
      await app.db.pool.query<{ title: string; status: string }>(sql`
        SELECT title, status FROM memos WHERE workspace_id = ${workspaceId} ORDER BY title, created_at
      `)
    ).rows
  /** The memo batch's queue entry for the conversation holding an ingested message. */
  const conversationItem = async (externalId: string) =>
    (
      await app.db.pool.query<{ processed: boolean; fingerprint: string | null }>(sql`
        SELECT p.processed_at IS NOT NULL AS processed, p.classified_fingerprint AS fingerprint
        FROM ingest_refs r
        JOIN conversations c ON c.workspace_id = r.workspace_id AND r.record_id = ANY(c.message_ids)
        JOIN memo_pending_items p
          ON p.workspace_id = c.workspace_id AND p.item_type = 'conversation' AND p.item_id = c.id
        WHERE r.workspace_id = ${workspaceId} AND r.kind = 'message' AND r.external_id = ${externalId}
      `)
    ).rows

  beforeAll(async () => {
    app = await startMemoryTestApp("e2e", { now: () => new Date(Date.now() + QUIET_GATES_PASSED_MS) })
    ;({ workspaceId, integrationKey } = await app.createWorkspace())

    const { status, body } = await app.ingest(integrationKey, conversation)
    expect({ status, statuses: body.results.map((result) => result.status) }).toEqual({
      status: 200,
      statuses: conversation.map(() => "applied"),
    })
    await app.memory.drain()

    const [ada, bea, cy] = [0, 1, 2].map((index) => recordIdOf(body.results[index])!)
    keys = {
      ada: await app.personalKeyFor(workspaceId, ada!),
      bea: await app.personalKeyFor(workspaceId, bea!),
      cy: await app.personalKeyFor(workspaceId, cy!),
    }
  })

  afterAll(async () => {
    await app?.stop()
  })

  test("members see every memo; the non-member sees only the public channel's", async () => {
    const publicTitles = [publicLaunch.markdown, publicRetro.markdown].toSorted()
    const everyTitle = [...publicTitles, privateBudget.markdown, privateVenue.markdown].toSorted()
    expect({
      ada: titlesOf(await listAll(keys.ada)),
      bea: titlesOf(await listAll(keys.bea)),
      cy: titlesOf(await listAll(keys.cy)),
    }).toEqual({ ada: everyTitle, bea: everyTitle, cy: publicTitles })
  })

  test("a member finds the private memo by search and recall, and gets it with each source's permalink", async () => {
    const budget = await memoByTitle(keys.bea, privateBudget.markdown)

    const searched = await app.query<{ data: WireMemoSearchResult[] }>(keys.bea, "POST", workspaceId, "/memos/search", {
      query: "offsite budget",
    })
    const recalled = await app.query<{ data: Array<{ id: string }>; outcome: string }>(
      keys.bea,
      "POST",
      workspaceId,
      "/memos/recall",
      { query: "what is the offsite budget?" }
    )
    const fetched = await app.query(keys.bea, "GET", workspaceId, `/memos/${budget.id}`)

    expect({
      searchFound: searched.body.data.some((result) => result.memo.id === budget.id),
      recallFound: recalled.body.data.some((memo) => memo.id === budget.id),
      recallOutcome: recalled.body.outcome,
      getStatus: fetched.status,
      wireShape: memoDetailSchema.safeParse(fetched.body.data).success,
      sources: fetched.body.data.sourceMessages.map((source: { content: string; permalink: string | null }) => ({
        content: source.content,
        permalink: source.permalink,
      })),
    }).toEqual({
      searchFound: true,
      recallFound: true,
      recallOutcome: "recalled",
      getStatus: 200,
      wireShape: true,
      sources: [privateBudget, privateThreadReply].map((source) => ({
        content: source.markdown,
        permalink: source.permalink,
      })),
    })
  })

  test("the non-member gets an empty search, nothing recalled and 404 for the private memo and its thread", async () => {
    const budget = await memoByTitle(keys.ada, privateBudget.markdown)
    const venue = await memoByTitle(keys.ada, privateVenue.markdown)

    const searched = await app.query(keys.cy, "POST", workspaceId, "/memos/search", { query: "offsite budget" })
    const recalled = await app.query(keys.cy, "POST", workspaceId, "/memos/recall", { query: "offsite budget" })
    const budgetGet = await app.query(keys.cy, "GET", workspaceId, `/memos/${budget.id}`)
    const venueGet = await app.query(keys.cy, "GET", workspaceId, `/memos/${venue.id}`)

    const privateIds = [budget.id, venue.id]
    expect({
      searchedPrivate: searched.body.data.filter((result: WireMemoSearchResult) => privateIds.includes(result.memo.id)),
      recalledPrivate: recalled.body.data.filter((memo: { id: string }) => privateIds.includes(memo.id)),
      budgetGet: { status: budgetGet.status, code: budgetGet.body.code },
      venueGet: { status: venueGet.status, code: venueGet.body.code },
    }).toEqual({
      searchedPrivate: [],
      recalledPrivate: [],
      budgetGet: { status: 404, code: "NOT_FOUND" },
      venueGet: { status: 404, code: "NOT_FOUND" },
    })
  })

  test("the same batch again is all stale and makes no second memo", async () => {
    const before = await memoRows()
    const { body } = await app.ingest(integrationKey, conversation)
    await app.memory.drain()

    expect({ statuses: body.results.map((result) => result.status), memos: await memoRows() }).toEqual({
      statuses: conversation.map(() => "stale"),
      memos: before,
    })
  })

  test("an edit is re-classified by a second batch, which keeps the conversation's memo", async () => {
    const retro = await memoByTitle(keys.cy, publicRetro.markdown)
    const before = await memoRows()
    const [classifiedBefore] = await conversationItem(publicRetro.externalId)
    const edited = "Synthetic retro happens every Friday"
    await app.ingest(integrationKey, [edit(publicRetro, 25, edited)])
    await app.memory.drain()

    const fetched = await app.query(keys.cy, "GET", workspaceId, `/memos/${retro.id}`)
    const [classifiedAfter] = await conversationItem(publicRetro.externalId)
    expect({
      sources: fetched.body.data.sourceMessages.map((source: { content: string }) => source.content),
      memos: await memoRows(),
      processed: classifiedAfter?.processed,
      reclassified: classifiedAfter?.fingerprint !== classifiedBefore?.fingerprint,
    }).toEqual({ sources: [edited], memos: before, processed: true, reclassified: true })
    expect(classifiedBefore).toMatchObject({ processed: true, fingerprint: expect.any(String) })
  })

  test("deleting a memo's only source retires the memo, and a second batch re-reads the conversation without it", async () => {
    const launch = await memoByTitle(keys.cy, publicLaunch.markdown)
    const before = await memoRows()
    await app.ingest(integrationKey, [remove(publicLaunch.externalId, 60)])
    await app.memory.drain()

    const fetched = await app.query(keys.cy, "GET", workspaceId, `/memos/${launch.id}`)
    expect({
      listed: (await listAll(keys.cy)).some((result) => result.memo.id === launch.id),
      status: fetched.body.data?.memo.status,
      items: await conversationItem(publicLaunch.externalId),
      memos: await memoRows(),
    }).toEqual({
      listed: false,
      status: "archived",
      items: [{ processed: true, fingerprint: expect.anything() }],
      memos: before.map((memo) => (memo.title === publicLaunch.markdown ? { ...memo, status: "archived" } : memo)),
    })
  })

  test("a reader made guest is refused at once and no longer gets the public memos", async () => {
    const before = await app.query(keys.cy, "POST", workspaceId, "/memos/search", { query: "" })
    await app.ingest(integrationKey, [author(CY, "Synthetic Cy", { guest: true, version: at(70) })])
    const after = await app.query(keys.cy, "POST", workspaceId, "/memos/search", { query: "" })

    expect({
      before: { status: before.status, found: before.body.data?.length > 0 },
      after: { status: after.status, data: after.body.data },
    }).toEqual({ before: { status: 200, found: true }, after: { status: 401, data: undefined } })
  })
})
