import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { PoolClient } from "pg"
import { sql } from "@threahq/backend-common"
import type { BoundaryExtractor, ExtractionContext, SplitContext } from "@threahq/memory"
import { BoundaryExtractionService, StubBoundaryExtractor } from "@threahq/memory"
import { memoryServiceHost } from "../../src/host"
import { IngestRepository } from "../../src/ingest/repository"
import { createStubAIParts } from "../../src/main-deps"
import { startMemoryTestApp, until, type MemoryTestApp } from "../app"
import { author, container, message } from "../ingest-ops"

const ADA = "U0SYNTHA1"
const BEA = "U0SYNTHB2"
const CHANNEL = "C0SYNTH01"

/** Joins the stream's live conversation when there is one, so an in-order line ends as one conversation. */
class ContinuingExtractor implements BoundaryExtractor {
  readonly log: string[] = []
  readonly placedIds: string[] = []
  private readonly stub = new StubBoundaryExtractor()

  async extract(context: ExtractionContext) {
    const text = context.newMessage.contentMarkdown
    this.log.push(`start ${text}`)
    this.placedIds.push(context.newMessage.id)
    try {
      await Bun.sleep(25)
      const live = context.activeConversations[0]
      return live
        ? { assignments: [{ conversationId: live.id, isPrimary: true }], confidence: 1 }
        : {
            assignments: [{ conversationId: null, isPrimary: true }],
            newConversationTopic: "Synthetic key rotation",
            confidence: 1,
          }
    } finally {
      this.log.push(`end ${text}`)
    }
  }

  splitConversation(context: SplitContext) {
    return this.stub.splitConversation(context)
  }
}

describe("placement order", () => {
  let app: MemoryTestApp
  const extractor = new ContinuingExtractor()

  beforeAll(async () => {
    app = await startMemoryTestApp("placement_order", {
      ai: createStubAIParts({ boundaryExtractor: extractor }),
    })
  })

  afterAll(async () => {
    await app?.stop()
  })

  test("one ingest batch of a channel's messages reaches the extractor one at a time, in written order", async () => {
    const texts = [
      "Synthetic key rotation is due this week",
      "Which key, the staging one?",
      "Yes, the staging signing key",
      "I will rotate the key by Wednesday",
    ]
    const { workspaceId, integrationKey } = await app.createWorkspace()
    const { status } = await app.ingest(integrationKey, [
      author(ADA, "Synthetic Ada"),
      author(BEA, "Synthetic Bea"),
      container(CHANNEL, "public"),
      ...texts.map((text, i) => message(CHANNEL, (i + 1) * 10, i % 2 === 0 ? ADA : BEA, text)),
    ])
    await app.memory.drain()

    const conversations = await app.db.pool.query<{ message_ids: string[] }>(sql`
      SELECT message_ids FROM conversations WHERE workspace_id = ${workspaceId}
    `)
    const line = await app.db.pool.query(sql`
      SELECT message_id FROM boundary_pending_messages WHERE workspace_id = ${workspaceId}
    `)
    expect({
      status,
      placements: extractor.log,
      conversations: conversations.rows.map((row) => row.message_ids),
      line: line.rows,
    }).toEqual({
      status: 200,
      placements: texts.flatMap((text) => [`start ${text}`, `end ${text}`]),
      conversations: [extractor.placedIds],
      line: [],
    })
  }, 60_000)
})

describe("a thread reply's placement beside a writer that locks the reply, then the thread", () => {
  let app: MemoryTestApp
  const service = () => new BoundaryExtractionService(app.db.pool, new StubBoundaryExtractor(), memoryServiceHost)

  beforeAll(async () => {
    app = await startMemoryTestApp("placement_locks")
  })

  afterAll(async () => {
    await app?.stop()
  })

  async function seedThread() {
    const { workspaceId, integrationKey } = await app.createWorkspace()
    const parent = message(CHANNEL, 10, ADA, "Synthetic key rotation is due this week")
    const reply = message(CHANNEL, 11, BEA, "The staging one first", { threadParentExternalId: parent.externalId })
    await app.ingest(integrationKey, [
      author(ADA, "Synthetic Ada"),
      author(BEA, "Synthetic Bea"),
      container(CHANNEL, "public"),
      parent,
      reply,
    ])
    await app.memory.drain()
    const { rows } = await app.db.pool.query<{ reply_id: string; thread_id: string; anchor_id: string }>(sql`
      SELECT m.id AS reply_id, t.id AS thread_id, t.parent_anchor_id AS anchor_id
      FROM messages m JOIN streams t ON t.workspace_id = m.workspace_id AND t.id = m.stream_id
      WHERE m.workspace_id = ${workspaceId} AND t.type = 'thread'
    `)
    return { workspaceId, ...rows[0]! }
  }

  /**
   * Runs `first` in a writer transaction, places the reply once that blocks it, then runs `then` and commits. The
   * writer checks for a lock cycle long before the placement does, so a cycle aborts the writer, where the test sees
   * it, rather than the placement, whose transaction retries it away.
   */
  async function raceWriter(
    seeded: Awaited<ReturnType<typeof seedThread>>,
    first: (writer: PoolClient) => Promise<unknown>,
    then: (writer: PoolClient) => Promise<unknown>
  ) {
    const writer = await app.db.pool.connect()
    try {
      await writer.query("BEGIN")
      await writer.query("SET LOCAL deadlock_timeout = '10ms'")
      await first(writer)
      const writerPid = (await writer.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid
      const placing = service()
        .processMessage(seeded.reply_id, seeded.thread_id, seeded.workspaceId)
        .then(
          () => "placed",
          (error: Error) => error.message
        )
      await until(async () => {
        const { rows } = await app.db.pool.query(sql`
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> ${writerPid}
        `)
        return rows.length > 0 ? true : null
      })
      const writerOutcome = await then(writer).then(
        async () => {
          await writer.query("COMMIT")
          return "committed"
        },
        async (error: Error) => {
          await writer.query("ROLLBACK")
          return error.message
        }
      )
      return { writer: writerOutcome, placement: await placing }
    } finally {
      writer.release()
    }
  }

  test("an ingest delete of the reply and the placement both finish", async () => {
    const seeded = await seedThread()
    const outcome = await raceWriter(
      seeded,
      (writer) =>
        IngestRepository.markMessagesDeleted(writer, seeded.workspaceId, [
          { id: seeded.reply_id, deletedAt: new Date().toISOString() },
        ]),
      (writer) => IngestRepository.refreshReplyCounts(writer, seeded.workspaceId, [seeded.thread_id])
    )
    expect(outcome).toEqual({ writer: "committed", placement: "placed" })
  }, 30_000)

  test("a move holding the anchor while it re-parents the anchor's thread, and the placement, both finish", async () => {
    const seeded = await seedThread()
    const outcome = await raceWriter(
      seeded,
      (writer) =>
        writer.query(sql`
          SELECT id FROM messages WHERE workspace_id = ${seeded.workspaceId} AND id = ${seeded.anchor_id} FOR UPDATE
        `),
      (writer) =>
        writer.query(sql`
          UPDATE streams SET reply_count = reply_count WHERE workspace_id = ${seeded.workspaceId} AND id = ${seeded.thread_id}
        `)
    )
    expect(outcome).toEqual({ writer: "committed", placement: "placed" })
  }, 30_000)
})
