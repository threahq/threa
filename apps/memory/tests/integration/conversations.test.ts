import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { conversationId, sql } from "@threahq/backend-common"
import { ConversationRepository } from "@threahq/memory"
import type { IngestOpResult } from "@threahq/types"
import { startMemoryTestApp, type MemoryTestApp } from "../app"
import { at, author, container, isoAt, members, message } from "../ingest-ops"

const ADA = "U0SYNTHA1"
const BEA = "U0SYNTHB2"
const PUBLIC = "C0SYNTH01"
const PRIVATE = "C0SYNTH02"

interface StreamRef {
  id: string
  type: string
  name: string | null
}

interface ConversationRow {
  id: string
  streamId: string
  stream: StreamRef | null
  rootStream: StreamRef | null
  topicSummary: string | null
  messageCount: number
  participantIds: string[]
  lastActivityAt: string
}

interface ConversationPage {
  data: ConversationRow[]
  hasMore: boolean
  cursor?: string
}

interface ConversationMessage {
  streamId: string
  content: string
  authorName: string | null
  permalink: string | null
}

interface ConversationDetail extends ConversationRow {
  messages: ConversationMessage[]
  hasMoreMessages: boolean
}

const recordIdOf = (result: IngestOpResult | undefined) => (result?.status === "applied" ? result.recordId : null)

const topicsOf = (page: ConversationPage) => page.data.map((row) => row.topicSummary)

/**
 * Ada and Bea share the public #general; #planning is Ada's alone. In #general, the inspection message has two thread
 * replies; the ferry reply sits in a conversation of its own, anchored on the thread.
 */
describe("conversations through the memory service", () => {
  let app: MemoryTestApp
  let workspaceId: string
  let integrationKey: string
  let keys: { ada: string; bea: string }
  let ids: { general: string; planning: string; thread: string; ada: string; bea: string }
  let conversations: { inspection: string; ferry: string; quarry: string }

  const inspection = message(PUBLIC, 10, ADA, "Synthetic lighthouse inspection is booked for Friday")
  const keysReply = message(PUBLIC, 11, BEA, "Synthetic lighthouse keys are with the harbourmaster", {
    threadParentExternalId: inspection.externalId,
  })
  const ferryReply = message(PUBLIC, 12, ADA, "Synthetic ferry leaves at nine", {
    threadParentExternalId: inspection.externalId,
  })
  const quarry = message(PRIVATE, 20, ADA, "Synthetic quarry survey needs a second quote")
  const budget = message(PUBLIC, 30, BEA, "Synthetic harbour budget is approved")

  beforeAll(async () => {
    app = await startMemoryTestApp("conversations")
    const created = await app.createWorkspace()
    workspaceId = created.workspaceId
    integrationKey = created.integrationKey
    const { status, body } = await app.ingest(created.integrationKey, [
      author(ADA, "Synthetic Ada"),
      author(BEA, "Synthetic Bea"),
      container(PUBLIC, "public", { name: "general" }),
      container(PRIVATE, "private", { name: "planning" }),
      members(PUBLIC, [ADA, BEA]),
      members(PRIVATE, [ADA]),
      inspection,
      keysReply,
      ferryReply,
      quarry,
      budget,
    ])
    expect(status).toBe(200)
    await app.memory.drain()
    const [ada, bea, general, planning, , , inspectionId, , ferryId, quarryId] = body.results.map(recordIdOf)
    const pool = app.db.pool
    const thread = await pool.query<{ id: string }>(sql`
      SELECT id FROM streams WHERE workspace_id = ${workspaceId} AND type = 'thread'
    `)
    ids = { general: general!, planning: planning!, thread: thread.rows[0]!.id, ada: ada!, bea: bea! }

    // The stub files every thread reply in its anchor's conversation; a thread-anchored one is seeded directly.
    const inspectionConversation = await ConversationRepository.findPrimaryByMessageId(pool, workspaceId, inspectionId!)
    const ferry = await ConversationRepository.insert(pool, {
      id: conversationId(),
      workspaceId,
      streamId: ids.thread,
      topicSummary: "Synthetic ferry",
      lastActivityAt: new Date(isoAt(12)),
    })
    await ConversationRepository.removePrimaryMessage(pool, workspaceId, inspectionConversation!.id, ferryId!)
    await ConversationRepository.addPrimaryMessage(pool, workspaceId, ferry.id, ferryId!, ids.ada)
    const quarryConversation = await ConversationRepository.findPrimaryByMessageId(pool, workspaceId, quarryId!)
    conversations = { inspection: inspectionConversation!.id, ferry: ferry.id, quarry: quarryConversation!.id }

    keys = { ada: await app.personalKeyFor(workspaceId, ada!), bea: await app.personalKeyFor(workspaceId, bea!) }
  })

  afterAll(async () => {
    await app?.stop()
  })

  const list = (key: string, query = "") =>
    app.query<ConversationPage>(key, "GET", workspaceId, `/conversations${query}`)
  const read = (key: string, id: string) =>
    app.query<{ data: ConversationDetail }>(key, "GET", workspaceId, `/conversations/${id}`)

  test("a member lists the channel's conversations and the thread's, newest activity first, each naming its stream", async () => {
    const { status, body } = await list(keys.bea)
    const general = { id: ids.general, type: "channel", name: "general" }
    expect({
      status,
      hasMore: body.hasMore,
      cursor: body.cursor,
      rows: body.data.map(({ id, stream, rootStream, messageCount, participantIds, lastActivityAt }) => ({
        id,
        stream,
        rootStream,
        messageCount,
        participantIds: participantIds.toSorted(),
        lastActivityAt,
      })),
    }).toEqual({
      status: 200,
      hasMore: false,
      cursor: undefined,
      rows: [
        {
          id: expect.any(String),
          stream: general,
          rootStream: null,
          messageCount: 1,
          participantIds: [ids.bea],
          lastActivityAt: isoAt(30),
        },
        {
          id: conversations.ferry,
          stream: { id: ids.thread, type: "thread", name: null },
          rootStream: general,
          messageCount: 1,
          participantIds: [ids.ada],
          lastActivityAt: isoAt(12),
        },
        {
          id: conversations.inspection,
          stream: general,
          rootStream: null,
          messageCount: 2,
          participantIds: [ids.ada, ids.bea].toSorted(),
          lastActivityAt: expect.any(String),
        },
      ],
    })
  })

  test("a private channel the user is not in never appears, and reading its conversation is a 404", async () => {
    const outsider = await list(keys.bea)
    const member = await list(keys.ada)
    const quarryTopic = quarry.markdown
    expect({
      outsider: topicsOf(outsider.body).includes(quarryTopic),
      member: topicsOf(member.body).includes(quarryTopic),
      outsiderRead: (await read(keys.bea, conversations.quarry)).status,
      memberRead: (await read(keys.ada, conversations.quarry)).status,
      outsiderFilter: (await app.query(keys.bea, "GET", workspaceId, `/conversations?stream=${ids.planning}`)).body,
      unknown: (await app.query(keys.ada, "GET", workspaceId, "/conversations/conv_synthetic")).body,
    }).toEqual({
      outsider: false,
      member: true,
      outsiderRead: 404,
      memberRead: 200,
      outsiderFilter: { error: "Stream not found", code: "NOT_FOUND" },
      unknown: { error: "Conversation not found", code: "NOT_FOUND" },
    })
  })

  test("reading a conversation returns its messages oldest first, across the channel and its thread, with authors and permalinks", async () => {
    const {
      status,
      body: { data: body },
    } = await read(keys.bea, conversations.inspection)
    expect({
      status,
      id: body.id,
      hasMoreMessages: body.hasMoreMessages,
      messages: body.messages.map(({ streamId, content, authorName, permalink }) => ({
        streamId,
        content,
        authorName,
        permalink,
      })),
    }).toEqual({
      status: 200,
      id: conversations.inspection,
      hasMoreMessages: false,
      messages: [
        {
          streamId: ids.general,
          content: inspection.markdown,
          authorName: "Synthetic Ada",
          permalink: inspection.permalink,
        },
        {
          streamId: ids.thread,
          content: keysReply.markdown,
          authorName: "Synthetic Bea",
          permalink: keysReply.permalink,
        },
      ],
    })
  })

  test("a hidden container's conversations drop out of the list and read as 404, even for a member", async () => {
    const hidden = await app.ingest(integrationKey, [
      { op: "container.hidden.set", externalId: PRIVATE, hidden: true, version: at(100) },
    ])
    expect({
      hidden: hidden.body.results.map((result) => result.status),
      listed: topicsOf((await list(keys.ada)).body).includes(quarry.markdown),
      read: (await read(keys.ada, conversations.quarry)).status,
      filter: (await list(keys.ada, `?stream=${ids.planning}`)).status,
    }).toEqual({ hidden: ["applied"], listed: false, read: 404, filter: 404 })
  })

  test("should list every conversation exactly once across pages when activity timestamps carry microseconds", async () => {
    const visible = (await list(keys.bea)).body.data.map((row) => row.id)
    await app.db.pool.query(sql`
      UPDATE conversations
      SET last_activity_at = '2026-01-01T00:00:00.123000Z'::timestamptz
        + make_interval(secs => (array_position(${visible}::text[], id) * 100)::float8 / 1000000)
      WHERE workspace_id = ${workspaceId} AND id = ANY(${visible}::text[])
    `)

    const paged: string[] = []
    let cursor: string | undefined
    do {
      const query: string = cursor ? `?limit=1&cursor=${encodeURIComponent(cursor)}` : "?limit=1"
      const page: ConversationPage = (await list(keys.bea, query)).body
      paged.push(...page.data.map((row) => row.id))
      cursor = page.hasMore ? page.cursor : undefined
    } while (cursor && paged.length <= visible.length)

    expect({ count: paged.length, ids: paged.toSorted() }).toEqual({ count: visible.length, ids: visible.toSorted() })
  })
})
