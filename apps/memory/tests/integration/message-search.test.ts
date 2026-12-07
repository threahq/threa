import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import { sql } from "@threahq/backend-common"
import { StubEmbeddingService, type EmbeddingContext } from "@threahq/memory"
import type { IngestOp, IngestOpResult } from "@threahq/types"
import { DailyBudgetGate, DailySpendRecorder } from "../../src/ai-spend"
import { createStubAIParts } from "../../src/main-deps"
import { startMemoryTestApp, type MemoryTestApp } from "../app"
import { author, container, edit, members, message } from "../ingest-ops"

const ADA = "U0SYNTHA1"
const BEA = "U0SYNTHB2"
const PUBLIC = "C0SYNTH01"
const PRIVATE = "C0SYNTH02"

const MIGRATION_PATH = resolve(import.meta.dir, "../../src/db/migrations/20261207120100_backfill_message_search.sql")

interface StreamRef {
  type: string
  name: string | null
}

interface Hit {
  content: string
  permalink: string | null
  authorName?: string | null
  stream?: StreamRef | null
  rootStream?: StreamRef | null
}

interface SearchBody {
  results: Hit[]
  clusters: Array<{ hits: Hit[] }>
  memos: Array<{ memo: { title: string } }>
  semantic: string
}

const recordIdOf = (result: IngestOpResult | undefined) => (result?.status === "applied" ? result.recordId : null)

type MessageOp = ReturnType<typeof message>

const contentsOf = (hits: Hit[]) => hits.map((hit) => hit.content).toSorted()
const linksOf = (hits: Hit[]) =>
  hits.map(({ content, permalink }) => ({ content, permalink })).toSorted((a, b) => a.content.localeCompare(b.content))
const ingested = (ops: MessageOp[]): Hit[] => ops.map((op) => ({ content: op.markdown, permalink: op.permalink }))

/** Ada and Bea, a public channel with a thread, and a private channel of Ada's with a thread; returns both personal keys. */
async function seedWorkspace(app: MemoryTestApp, ops: IngestOp[]) {
  const { workspaceId, integrationKey } = await app.createWorkspace()
  const { status, body } = await app.ingest(integrationKey, [
    author(ADA, "Synthetic Ada"),
    author(BEA, "Synthetic Bea"),
    container(PUBLIC, "public", { name: "general" }),
    container(PRIVATE, "private", { name: "planning" }),
    members(PUBLIC, [ADA, BEA]),
    members(PRIVATE, [ADA]),
    ...ops,
  ])
  expect(status).toBe(200)
  await app.memory.drain()
  const [ada, bea] = body.results.map(recordIdOf)
  return {
    workspaceId,
    integrationKey,
    keys: { ada: await app.personalKeyFor(workspaceId, ada!), bea: await app.personalKeyFor(workspaceId, bea!) },
  }
}

async function search(app: MemoryTestApp, personalKey: string, workspaceId: string, body: Record<string, unknown>) {
  const response = await app.query<SearchBody>(personalKey, "POST", workspaceId, "/search", body)
  expect(response.status).toBe(200)
  return response.body
}

describe("message search through the memory service", () => {
  let app: MemoryTestApp
  let workspaceId: string
  let keys: { ada: string; bea: string }

  const publicParent = message(PUBLIC, 10, ADA, "Synthetic lighthouse inspection is booked for Friday")
  const publicReply = message(PUBLIC, 11, BEA, "Synthetic lighthouse keys are with the harbourmaster", {
    threadParentExternalId: publicParent.externalId,
  })
  const privateParent = message(PRIVATE, 20, ADA, "Synthetic quarry survey budget draft")
  const privateReply = message(PRIVATE, 21, ADA, "Synthetic quarry survey needs a second quote", {
    threadParentExternalId: privateParent.externalId,
  })

  beforeAll(async () => {
    app = await startMemoryTestApp("message_search")
    ;({ workspaceId, keys } = await seedWorkspace(app, [publicParent, publicReply, privateParent, privateReply]))
  })

  afterAll(async () => {
    await app?.stop()
  })

  test("a reader finds a public channel's message and its thread reply, each with its ingested permalink", async () => {
    const found = await search(app, keys.bea, workspaceId, { query: "lighthouse" })
    const expected = linksOf(ingested([publicParent, publicReply]))
    expect({
      semantic: found.semantic,
      results: linksOf(found.results),
      clusterHits: linksOf(found.clusters.flatMap((cluster) => cluster.hits)),
    }).toEqual({ semantic: "applied", results: expected, clusterHits: expected })
  })

  test("a hit names its author, its stream and the channel a thread hangs under", async () => {
    const found = await search(app, keys.bea, workspaceId, { query: "lighthouse" })
    const named = (hits: Hit[]) =>
      hits
        .map(({ content, authorName, stream, rootStream }) => ({
          content,
          authorName,
          stream: stream && { type: stream.type, name: stream.name },
          rootStream: rootStream && { type: rootStream.type, name: rootStream.name },
        }))
        .toSorted((a, b) => a.content.localeCompare(b.content))
    const expected = [
      {
        content: publicParent.markdown,
        authorName: "Synthetic Ada",
        stream: { type: "channel", name: "general" },
        rootStream: null,
      },
      {
        content: publicReply.markdown,
        authorName: "Synthetic Bea",
        stream: { type: "thread", name: null },
        rootStream: { type: "channel", name: "general" },
      },
    ]
    expect({
      results: named(found.results),
      clusterHits: named(found.clusters.flatMap((cluster) => cluster.hits)),
    }).toEqual({ results: expected, clusterHits: expected })
  })

  test("a non-member gets nothing from a private channel or its threads; a member gets both", async () => {
    const outsider = await search(app, keys.bea, workspaceId, { query: "quarry" })
    const member = await search(app, keys.ada, workspaceId, { query: "quarry" })
    const readableTo = (body: SearchBody) => ({
      results: contentsOf(body.results),
      clusterHits: contentsOf(body.clusters.flatMap((cluster) => cluster.hits)),
    })
    const publicOnly = contentsOf(ingested([publicParent, publicReply]))
    const everything = contentsOf(ingested([publicParent, publicReply, privateParent, privateReply]))
    // The stub embedding is a zero vector, so the semantic leg returns every readable message, whatever the query.
    expect({ outsider: readableTo(outsider), member: readableTo(member) }).toEqual({
      outsider: { results: publicOnly, clusterHits: publicOnly },
      member: { results: everything, clusterHits: everything },
    })
  })

  test("a stream type filter narrows the messages, the clusters and the memos alike", async () => {
    const foundIn = async (type: string) => {
      const found = await search(app, keys.ada, workspaceId, { query: "Synthetic", type: [type] })
      return {
        results: contentsOf(found.results),
        clusterHits: contentsOf(found.clusters.flatMap((cluster) => cluster.hits)),
        memos: found.memos.map((result) => result.memo.title).toSorted(),
      }
    }
    const parents = [publicParent.markdown, privateParent.markdown].toSorted()
    const replies = [publicReply.markdown, privateReply.markdown].toSorted()
    // The stub writes one memo per conversation, titled by its first message, on the channel the conversation is in.
    expect({ channel: await foundIn("channel"), thread: await foundIn("thread") }).toEqual({
      channel: { results: parents, clusterHits: parents, memos: parents },
      thread: { results: replies, clusterHits: replies, memos: [] },
    })
  })

  test("the with, in and status filters are refused as unsupported", async () => {
    const codeOf = async (body: Record<string, unknown>) => {
      const response = await app.query<{ code?: string }>(keys.ada, "POST", workspaceId, "/search", body)
      return { status: response.status, code: response.body.code }
    }
    const unsupported = { status: 400, code: "UNSUPPORTED_FILTER" }
    expect({
      with: await codeOf({ query: "lighthouse", with: ["usr_synthetic"] }),
      in: await codeOf({ query: "lighthouse", in: ["stream_synthetic"] }),
      status: await codeOf({ query: "lighthouse", status: ["active"] }),
    }).toEqual({ with: unsupported, in: unsupported, status: unsupported })
  })
})

describe("message search with the AI budget spent", () => {
  const BUDGET_MICRO_USD = 1_000_000
  let app: MemoryTestApp
  let gate: DailyBudgetGate

  beforeAll(async () => {
    const stub = new StubEmbeddingService()
    const admit = async (context: EmbeddingContext) => {
      const request = { workspaceId: context.workspaceId, functionId: context.functionId ?? "embedding" }
      const decision = await gate.admit(request)
      if (!decision.allowed) throw new AISpendDeniedError(request, decision.reason)
    }
    app = await startMemoryTestApp("message_search_budget", {
      ai: createStubAIParts({
        embeddingService: {
          embed: async (text, context) => {
            await admit(context)
            return stub.embed(text, context)
          },
          embedBatch: async (texts, context) => {
            await admit(context)
            return stub.embedBatch(texts, context)
          },
        },
      }),
    })
    gate = new DailyBudgetGate({ pool: app.db.pool, budgetMicroUsd: BUDGET_MICRO_USD })
  })

  afterAll(async () => {
    await app?.stop()
  })

  test("a spent budget answers with the keyword match and says the answer is keyword only", async () => {
    const note = message(PUBLIC, 10, ADA, "Synthetic lighthouse inspection is booked for Friday")
    const unrelated = message(PUBLIC, 20, BEA, "Synthetic quarry survey budget draft")
    const { workspaceId, keys } = await seedWorkspace(app, [note, unrelated])
    await new DailySpendRecorder(app.db.pool).recordUsage({
      workspaceId,
      functionId: "search-query",
      model: "openrouter:openai/text-embedding-3-small",
      provider: "openrouter",
      origin: "system",
      usage: { cost: 1 },
    })

    const found = await search(app, keys.ada, workspaceId, { query: "lighthouse" })
    expect({ semantic: found.semantic, results: linksOf(found.results) }).toEqual({
      semantic: "ai_budget_spent",
      results: linksOf(ingested([note])),
    })
  })
})

describe("message search backfill", () => {
  let app: MemoryTestApp

  beforeAll(async () => {
    app = await startMemoryTestApp("message_search_backfill")
  })

  afterAll(async () => {
    await app?.stop()
  })

  test("ingest embeds a message, and the enqueue migration's plan jobs restore the search config and embedding of one from before search", async () => {
    const { workspaceId } = await seedWorkspace(app, [
      message(PUBLIC, 10, ADA, "Synthetic lighthouse inspection is booked for Friday"),
    ])
    const indexed = await app.db.pool.query<{ search_config: string | null; embedded: boolean }>(sql`
      SELECT search_config, embedding IS NOT NULL AND embedding_source_hash IS NOT NULL AS embedded
      FROM messages WHERE workspace_id = ${workspaceId}
    `)
    await app.db.pool.query(sql`
      UPDATE messages SET search_config = NULL, embedding = NULL, embedding_source_hash = NULL
      WHERE workspace_id = ${workspaceId}
    `)

    await app.db.pool.query(await Bun.file(MIGRATION_PATH).text())
    const enqueued = await app.db.pool.query<{ backfill_name: string; delayed: boolean }>(sql`
      SELECT payload->>'backfillName' AS backfill_name, process_after >= NOW() + INTERVAL '10 minutes' AS delayed
      FROM queue_messages
      WHERE workspace_id = ${workspaceId} AND queue_name = 'backfill.plan' AND completed_at IS NULL
      ORDER BY backfill_name
    `)
    await app.db.pool.query(sql`
      UPDATE queue_messages SET process_after = NOW()
      WHERE workspace_id = ${workspaceId} AND queue_name = 'backfill.plan' AND completed_at IS NULL
    `)
    await app.memory.drain()
    const backfilled = await app.db.pool.query<{ search_config: string | null; embedded: boolean }>(sql`
      SELECT search_config, embedding IS NOT NULL AND embedding_source_hash IS NOT NULL AS embedded
      FROM messages WHERE workspace_id = ${workspaceId}
    `)

    expect({
      embeddedOnIngest: indexed.rows[0]!.embedded,
      enqueued: enqueued.rows,
      backfilled: backfilled.rows,
    }).toEqual({
      embeddedOnIngest: true,
      enqueued: [
        { backfill_name: "message-embeddings-context", delayed: true },
        { backfill_name: "message-search-config", delayed: true },
      ],
      backfilled: [{ search_config: indexed.rows[0]!.search_config, embedded: true }],
    })
  })

  test("an ingested edit re-embeds the message from its new text, and an edit too short to embed drops the embedding", async () => {
    const original = message(PUBLIC, 10, ADA, "Synthetic lighthouse inspection is booked for Friday")
    const { workspaceId, integrationKey } = await seedWorkspace(app, [original])
    const indexed = async () => {
      const { rows } = await app.db.pool.query<{ embedding_source_hash: string | null; embedded: boolean }>(sql`
        SELECT embedding_source_hash, embedding IS NOT NULL AS embedded FROM messages WHERE workspace_id = ${workspaceId}
      `)
      return rows[0]!
    }
    const before = await indexed()

    await app.ingest(integrationKey, [edit(original, 30, "Synthetic lighthouse inspection moved to Monday")])
    await app.memory.drain()
    const afterEdit = await indexed()

    await app.ingest(integrationKey, [edit(original, 40, "Moved")])
    await app.memory.drain()
    const afterShortEdit = await indexed()

    expect({
      embeddedBefore: before.embedded,
      embeddedAfterEdit: afterEdit.embedded,
      reEmbedded: afterEdit.embedding_source_hash !== before.embedding_source_hash,
      afterShortEdit,
    }).toEqual({
      embeddedBefore: true,
      embeddedAfterEdit: true,
      reEmbedded: true,
      afterShortEdit: { embedding_source_hash: null, embedded: false },
    })
  })
})
