import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { messageId, sql, streamId } from "@threahq/backend-common"
import {
  createMessageEmbeddingWorker,
  MemoService,
  StubBoundaryExtractor,
  StubEmbeddingService,
  StubMemoClassifier,
  StubMemorizer,
  type BoundaryExtractor,
  type ConversationMemorizer,
  type ExtractionContext,
  type MemorizerContext,
  type SplitContext,
  type WireMemoSearchResult,
} from "@threahq/memory"
import type { IngestOp, IngestOpResult } from "@threahq/types"
import { memoryServiceHost } from "../../src/host"
import { IngestRepository } from "../../src/ingest/repository"
import { createStubAIParts } from "../../src/main-deps"
import { startMemoryTestApp, until, type MemoryTestApp } from "../app"
import { at, author, container, isoAt, members, message } from "../ingest-ops"

const ADA = "U0SYNTHA1"
const BEA = "U0SYNTHB2"
const KEEP = "C0SYNTH01"
const GONE = "C0SYNTH02"

const keepNote = message(KEEP, 10, ADA, "Synthetic lighthouse inspection is booked for Friday")
const goneParent = message(GONE, 20, ADA, "Synthetic quarry survey budget draft")
const goneReply = message(GONE, 21, BEA, "Synthetic quarry survey needs a second quote", {
  threadParentExternalId: goneParent.externalId,
})

const recordIdOf = (result: IngestOpResult | undefined) => (result?.status === "applied" ? result.recordId : null)
/** The stub embeddings rank every message near any query, so only the keyword's own hits say what search found. */
const quarryHits = (hits: Array<{ content: string }>) =>
  hits
    .map((hit) => hit.content)
    .filter((content) => content.includes("quarry"))
    .toSorted()
const hide = (hidden: boolean, seconds: number): IngestOp => ({
  op: "container.hidden.set",
  externalId: GONE,
  hidden,
  version: at(seconds),
})
const purge = (externalId: string): IngestOp => ({ op: "container.purge", externalId })

/** Holds every extraction until `open`, so a purge can land while one is in flight. */
class GatedExtractor implements BoundaryExtractor {
  readonly started: string[] = []
  private readonly stub = new StubBoundaryExtractor()
  private release: () => void = () => {}
  private readonly gate = new Promise<void>((resolve) => {
    this.release = resolve
  })

  async extract(context: ExtractionContext) {
    this.started.push(context.newMessage.contentMarkdown)
    await this.gate
    return this.stub.extract(context)
  }

  splitConversation(context: SplitContext) {
    return this.stub.splitConversation(context)
  }

  open() {
    this.release()
  }
}

describe("a purge during an extraction", () => {
  let app: MemoryTestApp
  const extractor = new GatedExtractor()

  beforeAll(async () => {
    app = await startMemoryTestApp("container_removal_inflight", {
      ai: createStubAIParts({ boundaryExtractor: extractor }),
    })
  })

  afterAll(async () => {
    await app?.stop()
  })

  test("the extraction writes nothing back and its jobs finish without a dead letter", async () => {
    const { workspaceId, integrationKey } = await app.createWorkspace()
    await app.ingest(integrationKey, [author(ADA, "Synthetic Ada"), container(GONE, "public"), goneParent])
    await until(() => (extractor.started.length > 0 ? true : null))

    const { body } = await app.ingest(integrationKey, [hide(true, 100), purge(GONE)])
    extractor.open()
    await app.memory.drain()

    const rows = async (query: ReturnType<typeof sql>) => (await app.db.pool.query(query)).rows
    const streams = await rows(sql`SELECT id FROM streams WHERE workspace_id = ${workspaceId}`)
    const conversations = await rows(sql`SELECT id FROM conversations WHERE workspace_id = ${workspaceId}`)
    const conversationState = await rows(
      sql`SELECT message_id FROM message_conversation_state WHERE workspace_id = ${workspaceId}`
    )
    const pendingItems = await rows(sql`SELECT id FROM memo_pending_items WHERE workspace_id = ${workspaceId}`)
    const deadJobs = await rows(
      sql`SELECT queue_name FROM queue_messages WHERE workspace_id = ${workspaceId} AND dlq_at IS NOT NULL`
    )
    const deadEvents = await rows(sql`SELECT listener_id FROM outbox_dead_letters`)
    expect({
      results: body.results.map((result) => result.status),
      streams,
      conversations,
      conversationState,
      pendingItems,
      deadJobs,
      deadEvents,
    }).toEqual({
      results: ["applied", "applied"],
      streams: [],
      conversations: [],
      conversationState: [],
      pendingItems: [],
      deadJobs: [],
      deadEvents: [],
    })
  })
})

/** Holds every memorize call until `open`, so a hide can land while the model runs. */
class GatedMemorizer implements ConversationMemorizer {
  started = 0
  private readonly stub = new StubMemorizer()
  private release: () => void = () => {}
  private readonly gate = new Promise<void>((resolve) => {
    this.release = resolve
  })

  async memorizeConversation(formattedMessages: string, context: MemorizerContext) {
    this.started++
    await this.gate
    return this.stub.memorizeConversation(formattedMessages, context)
  }

  reviseMemo() {
    return this.stub.reviseMemo()
  }

  open() {
    this.release()
  }
}

describe("hiding a container while its work is queued", () => {
  let app: MemoryTestApp
  const memorizer = new GatedMemorizer()

  beforeAll(async () => {
    app = await startMemoryTestApp("container_hidden_inflight", {
      ai: createStubAIParts({
        createMemoService: (base) => new MemoService({ ...base, classifier: new StubMemoClassifier(), memorizer }),
      }),
    })
  })

  afterAll(async () => {
    await app?.stop()
  })

  test("a memo batch whose model call was running when the container was hidden saves nothing", async () => {
    const { workspaceId, integrationKey } = await app.createWorkspace()
    await app.ingest(integrationKey, [author(ADA, "Synthetic Ada"), container(GONE, "public"), goneParent])
    const drained = app.memory.drain()
    await until(() => (memorizer.started > 0 ? true : null))

    await app.ingest(integrationKey, [hide(true, 100)])
    memorizer.open()
    await drained

    const { rows } = await app.db.pool.query(sql`SELECT id FROM memos WHERE workspace_id = ${workspaceId}`)
    expect(rows).toEqual([])
  })

  test("an embedding job for a message in a hidden container embeds and writes nothing", async () => {
    const { workspaceId, integrationKey } = await app.createWorkspace()
    const { body } = await app.ingest(integrationKey, [
      author(ADA, "Synthetic Ada"),
      container(GONE, "public"),
      goneParent,
    ])
    await app.ingest(integrationKey, [hide(true, 100)])
    const embedded: string[] = []
    const embeddingService = new StubEmbeddingService()
    const embed = embeddingService.embed.bind(embeddingService)
    embeddingService.embed = async (text, options) => {
      embedded.push(text)
      return embed(text, options)
    }
    const messageId = recordIdOf(body.results[2])!

    await createMessageEmbeddingWorker({ pool: app.db.pool, embeddingService, streams: memoryServiceHost.streams })({
      id: "job_synthetic",
      data: { messageId, workspaceId },
    } as never)

    expect(embedded).toEqual([])
  })
})

describe("removing a container", () => {
  let app: MemoryTestApp

  async function seed() {
    const { workspaceId, integrationKey } = await app.createWorkspace()
    const { status, body } = await app.ingest(integrationKey, [
      author(ADA, "Synthetic Ada"),
      author(BEA, "Synthetic Bea"),
      container(KEEP, "public", { name: "general" }),
      container(GONE, "private", { name: "planning" }),
      members(KEEP, [ADA, BEA]),
      members(GONE, [ADA, BEA]),
      keepNote,
      goneParent,
      goneReply,
    ])
    expect({ status, statuses: new Set(body.results.map((result) => result.status)) }).toEqual({
      status: 200,
      statuses: new Set(["applied"]),
    })
    await app.memory.drain()
    const [ada] = body.results.map(recordIdOf)
    const streams = {
      keep: recordIdOf(body.results[2])!,
      gone: recordIdOf(body.results[3])!,
    }
    return { workspaceId, integrationKey, key: await app.personalKeyFor(workspaceId, ada!), streams }
  }

  beforeAll(async () => {
    app = await startMemoryTestApp("container_removal")
  })

  afterAll(async () => {
    await app?.stop()
  })

  describe("hidden, then shown again", () => {
    let ws: Awaited<ReturnType<typeof seed>>
    let goneMemoIds: string[]
    let goneConversationIds: string[]

    /** What Ada reads of the container on every read surface. */
    async function readGone() {
      const searched = await app.query(ws.key, "POST", ws.workspaceId, "/search", { query: "quarry survey" })
      const memoList = await app.query<{ data: WireMemoSearchResult[] }>(
        ws.key,
        "POST",
        ws.workspaceId,
        "/memos/search",
        {
          query: "",
        }
      )
      const memoSearch = await app.query<{ data: WireMemoSearchResult[] }>(
        ws.key,
        "POST",
        ws.workspaceId,
        "/memos/search",
        { query: "quarry survey" }
      )
      const recalled = await app.query<{ data: Array<{ id: string }> }>(
        ws.key,
        "POST",
        ws.workspaceId,
        "/memos/recall",
        {
          query: "what does the quarry survey need?",
        }
      )
      const fetched = await Promise.all(
        goneMemoIds.map((id) => app.query(ws.key, "GET", ws.workspaceId, `/memos/${id}`))
      )
      const channels = await app.query<{ data: Array<{ id: string }> }>(ws.key, "GET", ws.workspaceId, "/channels")
      const clusters: Array<{ conversation: { id: string } | null }> = searched.body.clusters
      return {
        messages: quarryHits(searched.body.results),
        conversations: [
          ...new Set(
            clusters.flatMap(({ conversation }) =>
              conversation && goneConversationIds.includes(conversation.id) ? [conversation.id] : []
            )
          ),
        ].toSorted(),
        searchMemos: searched.body.memos
          .map((result: WireMemoSearchResult) => result.memo.id)
          .filter((id: string) => goneMemoIds.includes(id))
          .toSorted(),
        memoList: memoList.body.data
          .map((result) => result.memo.id)
          .filter((id) => goneMemoIds.includes(id))
          .toSorted(),
        memoSearch: memoSearch.body.data
          .map((result) => result.memo.id)
          .filter((id) => goneMemoIds.includes(id))
          .toSorted(),
        recalled: recalled.body.data
          .map((memo) => memo.id)
          .filter((id) => goneMemoIds.includes(id))
          .toSorted(),
        memoGets: fetched.map((response) => response.status),
        channels: channels.body.data.map((channel) => channel.id).toSorted(),
      }
    }

    const shown = () => ({
      messages: [goneParent.markdown, goneReply.markdown].toSorted(),
      conversations: goneConversationIds,
      searchMemos: goneMemoIds,
      memoList: goneMemoIds,
      memoSearch: goneMemoIds,
      recalled: goneMemoIds,
      memoGets: goneMemoIds.map(() => 200),
      channels: [ws.streams.keep, ws.streams.gone].toSorted(),
    })

    beforeAll(async () => {
      ws = await seed()
      const memos = await app.db.pool.query<{ id: string }>(sql`
        SELECT id FROM memos
        WHERE workspace_id = ${ws.workspaceId} AND title = ANY(${[goneParent.markdown, goneReply.markdown]})
        ORDER BY id
      `)
      goneMemoIds = memos.rows.map((row) => row.id)
      const conversations = await app.db.pool.query<{ id: string }>(sql`
        SELECT c.id FROM conversations c
        JOIN streams s ON s.workspace_id = c.workspace_id AND s.id = c.stream_id
        WHERE c.workspace_id = ${ws.workspaceId} AND (s.id = ${ws.streams.gone} OR s.root_stream_id = ${ws.streams.gone})
        ORDER BY c.id
      `)
      goneConversationIds = conversations.rows.map((row) => row.id)
    })

    test("every read surface shows the container's messages, conversations and memos before the hide", async () => {
      const visible = await readGone()
      expect({ memos: goneMemoIds.length > 0, conversations: goneConversationIds.length > 0 }).toEqual({
        memos: true,
        conversations: true,
      })
      expect(visible).toEqual(shown())
    })

    test("a hidden container is absent from every read surface, takes no messages and is on the off list", async () => {
      const hidden = await app.ingest(ws.integrationKey, [hide(true, 100)])
      const late = await app.ingest(ws.integrationKey, [message(GONE, 30, ADA, "Synthetic quarry late note")])
      const off = await app.offContainers(ws.integrationKey)

      expect({
        hidden: hidden.body.results,
        late: late.body.results,
        off: off.body,
        read: await readGone(),
      }).toEqual({
        hidden: [{ index: 0, status: "applied", recordId: ws.streams.gone }],
        late: [{ index: 0, status: "rejected", code: "container_off" }],
        off: { externalIds: [GONE] },
        read: {
          messages: [],
          conversations: [],
          searchMemos: [],
          memoList: [],
          memoSearch: [],
          recalled: [],
          memoGets: goneMemoIds.map(() => 404),
          channels: [ws.streams.keep],
        },
      })
    })

    test("an older flag is stale; showing it again restores every surface", async () => {
      const stale = await app.ingest(ws.integrationKey, [hide(false, 50)])
      const unhidden = await app.ingest(ws.integrationKey, [hide(false, 200)])

      expect({
        stale: stale.body.results,
        shown: unhidden.body.results,
        off: (await app.offContainers(ws.integrationKey)).body,
        read: await readGone(),
      }).toEqual({
        stale: [{ index: 0, status: "stale" }],
        shown: [{ index: 0, status: "applied", recordId: ws.streams.gone }],
        off: { externalIds: [] },
        read: shown(),
      })
    })

    test("a message hidden before memory processed it gets no conversation and no embedding", async () => {
      const { workspaceId, integrationKey } = await app.createWorkspace()
      await app.ingest(integrationKey, [author(ADA, "Synthetic Ada"), container(GONE, "public")])
      await app.memory.drain()
      // Holding every listener's cursor row keeps the message's events unhandled until the hide has landed.
      const listeners = await app.db.pool.connect()
      try {
        await listeners.query("BEGIN")
        await listeners.query("SELECT listener_id FROM outbox_listeners FOR UPDATE")
        await app.ingest(integrationKey, [goneParent])
        await app.ingest(integrationKey, [hide(true, 100)])
        await listeners.query("ROLLBACK")
      } finally {
        listeners.release()
      }
      await app.memory.drain()

      const messages = await app.db.pool.query<{ embedded: boolean }>(sql`
        SELECT embedding IS NOT NULL AS embedded FROM messages WHERE workspace_id = ${workspaceId}
      `)
      const conversations = await app.db.pool.query(sql`
        SELECT id FROM conversations WHERE workspace_id = ${workspaceId}
      `)
      expect({
        messages: messages.rows,
        conversations: conversations.rows,
      }).toEqual({ messages: [{ embedded: false }], conversations: [] })
    })

    test("hiding a container memory has never seen is applied and changes nothing", async () => {
      const { body } = await app.ingest(ws.integrationKey, [
        { op: "container.hidden.set", externalId: "C0SYNTHZZ", hidden: true, version: at(300) },
      ])
      expect(body.results).toEqual([{ index: 0, status: "applied", recordId: null }])
    })
  })

  describe("purged", () => {
    let ws: Awaited<ReturnType<typeof seed>>
    let goneStreamIds: string[]

    /** Rows anywhere that belong to the purged streams or name one of their messages. */
    async function leftovers() {
      const count = async (query: ReturnType<typeof sql>) => Number((await app.db.pool.query(query)).rows[0].count)
      const ids = goneStreamIds
      const workspaceId = ws.workspaceId
      return {
        streams: await count(
          sql`SELECT count(*) FROM streams WHERE workspace_id = ${workspaceId} AND id = ANY(${ids})`
        ),
        messages: await count(
          sql`SELECT count(*) FROM messages WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${ids})`
        ),
        members: await count(
          sql`SELECT count(*) FROM stream_members WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${ids})`
        ),
        conversations: await count(
          sql`SELECT count(*) FROM conversations WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${ids})`
        ),
        conversationState: await count(sql`
          SELECT count(*) FROM message_conversation_state WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${ids})
        `),
        pendingItems: await count(
          sql`SELECT count(*) FROM memo_pending_items WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${ids})`
        ),
        streamState: await count(
          sql`SELECT count(*) FROM memo_stream_state WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${ids})`
        ),
        boundaryLine: await count(sql`
          SELECT count(*) FROM boundary_pending_messages WHERE workspace_id = ${workspaceId} AND root_stream_id = ANY(${ids})
        `),
        refs: await count(sql`
          SELECT count(*) FROM ingest_refs
          WHERE workspace_id = ${workspaceId}
            AND (external_id = ${GONE} OR external_id LIKE ${`${GONE}:%`})
        `),
        memos: await count(sql`
          SELECT count(*) FROM memos
          WHERE workspace_id = ${workspaceId}
            AND (title = ANY(${[goneParent.markdown, goneReply.markdown]}) OR source_stream_ids && ${ids}::text[])
        `),
        outbox: await outboxCount(ids),
      }
    }

    async function outboxCount(streamIds: string[]) {
      const result = await app.db.pool.query<{ count: string }>(sql`
        SELECT count(*) FROM outbox
        WHERE payload->>'workspaceId' = ${ws.workspaceId} AND payload->>'streamId' = ANY(${streamIds}::text[])
      `)
      return Number(result.rows[0]!.count)
    }

    const keepMemos = async () =>
      (
        await app.db.pool.query<{ title: string }>(sql`
          SELECT title FROM memos WHERE workspace_id = ${ws.workspaceId} ORDER BY title
        `)
      ).rows.map((row) => row.title)

    beforeAll(async () => {
      ws = await seed()
      const streams = await app.db.pool.query<{ id: string }>(sql`
        SELECT id FROM streams
        WHERE workspace_id = ${ws.workspaceId} AND (id = ${ws.streams.gone} OR root_stream_id = ${ws.streams.gone})
        ORDER BY id
      `)
      goneStreamIds = streams.rows.map((row) => row.id)
      expect(goneStreamIds.length).toBe(2)
      // A second memo from the kept channel that also cites a purged message: mixed memos go with the purge.
      await app.db.pool.query(sql`
        INSERT INTO memos (
          id, workspace_id, memo_type, source_message_id, source_conversation_id, title, abstract, source_message_ids,
          participant_ids, knowledge_type, source_stream_ids
        )
        SELECT 'memo_synthetic_mixed', m.workspace_id, m.memo_type, m.source_message_id, m.source_conversation_id,
               'Synthetic mixed memo',
               m.abstract, m.source_message_ids || ARRAY(
                 SELECT id FROM messages WHERE workspace_id = ${ws.workspaceId} AND stream_id = ${ws.streams.gone}
               ),
               m.participant_ids, m.knowledge_type, ARRAY[${ws.streams.keep}]::text[]
        FROM memos m
        WHERE m.workspace_id = ${ws.workspaceId} AND m.title = ${keepNote.markdown}
      `)
    })

    test("removes the container, its thread and everything derived from them; the other container stays", async () => {
      const before = await leftovers()
      await app.ingest(ws.integrationKey, [hide(true, 100)])
      const { status, body } = await app.ingest(ws.integrationKey, [purge(GONE)])

      const keepMessages = await app.db.pool.query<{ content_markdown: string }>(sql`
        SELECT content_markdown FROM messages WHERE workspace_id = ${ws.workspaceId} AND stream_id = ${ws.streams.keep}
      `)

      expect(before).toMatchObject({ streams: 2, messages: 2, refs: 4 })
      expect({ memos: before.memos > 0, outbox: before.outbox > 0 }).toEqual({ memos: true, outbox: true })
      expect({
        status,
        results: body.results,
        leftovers: await leftovers(),
        memos: await keepMemos(),
        keepMessages: keepMessages.rows.map((row) => row.content_markdown),
        keepOutbox: (await outboxCount([ws.streams.keep])) > 0,
      }).toEqual({
        status: 200,
        results: [{ index: 0, status: "applied", recordId: null }],
        leftovers: {
          streams: 0,
          messages: 0,
          members: 0,
          conversations: 0,
          conversationState: 0,
          pendingItems: 0,
          streamState: 0,
          boundaryLine: 0,
          refs: 0,
          memos: 0,
          outbox: 0,
        },
        memos: [keepNote.markdown],
        keepMessages: [keepNote.markdown],
        keepOutbox: true,
      })
    })

    test("purging again, or a container never seen, is applied", async () => {
      const { body } = await app.ingest(ws.integrationKey, [purge(GONE), purge("C0SYNTHZZ")])
      expect(body.results).toEqual([
        { index: 0, status: "applied", recordId: null },
        { index: 1, status: "applied", recordId: null },
      ])
    })

    test("the same id upserted after the purge is a fresh, visible container that takes messages", async () => {
      const { body } = await app.ingest(ws.integrationKey, [
        container(GONE, "private", { name: "planning", version: at(400) }),
        members(GONE, [ADA], at(400)),
        message(GONE, 410, ADA, "Synthetic quarry survey restarted"),
      ])
      const freshId = recordIdOf(body.results[0])
      await app.memory.drain()
      const searched = await app.query(ws.key, "POST", ws.workspaceId, "/search", { query: "quarry survey" })

      expect({
        statuses: body.results.map((result) => result.status),
        fresh: freshId !== null && !goneStreamIds.includes(freshId),
        found: quarryHits(searched.body.results),
      }).toEqual({
        statuses: ["applied", "applied", "applied"],
        fresh: true,
        found: ["Synthetic quarry survey restarted"],
      })
    })
  })
})

describe("a purge beside a channel extraction's write", () => {
  let app: MemoryTestApp

  beforeAll(async () => {
    app = await startMemoryTestApp("container_removal_locks")
  })

  afterAll(async () => {
    await app?.stop()
  })

  test("a reply whose id sorts before its anchor's cannot close a lock cycle", async () => {
    // Ingest mints a reply's id before its parent's when the reply arrives first.
    const { workspaceId } = await app.createWorkspace()
    const [replyId, anchorId] = [messageId(), messageId()].toSorted()
    const seeded = { container_id: streamId(), thread_id: streamId(), anchor_id: anchorId!, reply_id: replyId! }
    const stream = { visibility: "public", displayName: null, createdBy: "synthetic" } as const
    await IngestRepository.insertStreams(app.db.pool, workspaceId, [
      {
        ...stream,
        id: seeded.container_id,
        type: "channel",
        rootStreamId: null,
        parentStreamId: null,
        parentAnchorId: null,
      },
      {
        ...stream,
        id: seeded.thread_id,
        type: "thread",
        rootStreamId: seeded.container_id,
        parentStreamId: seeded.container_id,
        parentAnchorId: seeded.anchor_id,
      },
    ])
    const content = (text: string) => ({
      contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
      contentMarkdown: text,
      authorId: "usr_synthetic",
      createdAt: isoAt(20),
      editedAt: null,
    })
    await IngestRepository.insertMessages(app.db.pool, workspaceId, [
      { id: seeded.anchor_id, streamId: seeded.container_id, sequence: 1, ...content(goneParent.markdown) },
      { id: seeded.reply_id, streamId: seeded.thread_id, sequence: 1, ...content(goneReply.markdown) },
    ])

    // The extraction's write: the anchor it placed, then the replies that follow it.
    const extraction = await app.db.pool.connect()
    const purging = await app.db.pool.connect()
    try {
      await extraction.query("BEGIN")
      // A cycle aborts this side within 10ms, before the purge's own check runs.
      await extraction.query("SET LOCAL deadlock_timeout = '10ms'")
      await extraction.query(sql`
        SELECT id FROM messages WHERE workspace_id = ${workspaceId} AND id = ${seeded.anchor_id} FOR UPDATE
      `)
      const extractionPid = (await extraction.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid
      await purging.query("BEGIN")
      const purge = IngestRepository.purgeContainers(purging, workspaceId, "slack", [seeded.container_id]).then(
        async () => {
          await purging.query("COMMIT")
          return "committed"
        },
        async (error: Error) => {
          await purging.query("ROLLBACK")
          return error.message
        }
      )
      await until(async () => {
        const waiting = await app.db.pool.query(sql`
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> ${extractionPid}
        `)
        return waiting.rows.length > 0 ? true : null
      })
      const extracted = await extraction
        .query(sql`SELECT id FROM messages WHERE workspace_id = ${workspaceId} AND id = ${seeded.reply_id} FOR UPDATE`)
        .then(
          async () => {
            await extraction.query("COMMIT")
            return "committed"
          },
          async (error: Error) => {
            await extraction.query("ROLLBACK")
            return error.message
          }
        )
      expect({ extraction: extracted, purge: await purge }).toEqual({
        extraction: "committed",
        purge: "committed",
      })
    } finally {
      extraction.release()
      purging.release()
    }
  }, 30_000)
})
