import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import type { BoundaryExtractor, ExtractionContext, SplitContext } from "@threahq/memory"
import { StubBoundaryExtractor } from "@threahq/memory"
import { createStubAIParts } from "../../src/main-deps"
import { startMemoryTestApp, type MemoryTestApp } from "../app"
import { author, container, message } from "../ingest-ops"

const ADA = "U0SYNTHA1"
const BEA = "U0SYNTHB2"
const CHANNEL = "C0SYNTH01"
const QUIET_GATES_PASSED_MS = 2 * 60 * 60 * 1000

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
      now: () => new Date(Date.now() + QUIET_GATES_PASSED_MS),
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
