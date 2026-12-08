import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import { openStreamAccess } from "@threahq/memory"
import type { IngestOpResult } from "@threahq/types"
import { startMemoryTestApp, type MemoryTestApp } from "../app"
import { at, author, container, edit, isoAt, members, message, remove } from "../ingest-ops"

const ADA = "U0SYNTHA1"
const BEA = "U0SYNTHB2"
const CY = "U0SYNTHC3"
const PUBLIC = "C0SYNTH01"
const PRIVATE = "C0SYNTH02"

interface Workspace {
  workspaceId: string
  integrationKey: string
  users: { ada: string; bea: string; cy: string }
  streams: { public: string; private: string }
}

const recordIdOf = (result: IngestOpResult | undefined) => (result?.status === "applied" ? result.recordId : null)
const statuses = (results: IngestOpResult[]) => results.map((result) => result.status)

describe("ingest API", () => {
  let app: MemoryTestApp

  beforeAll(async () => {
    app = await startMemoryTestApp("ingest")
  })

  afterAll(async () => {
    await app?.stop()
  })

  async function ingest(workspace: Pick<Workspace, "integrationKey">, ops: Parameters<MemoryTestApp["ingest"]>[1]) {
    const { status, body } = await app.ingest(workspace.integrationKey, ops)
    expect(status).toBe(200)
    return body.results
  }

  /** Three authors, a public channel and a private one whose members are Ada and Bea. */
  async function setUpWorkspace(): Promise<Workspace> {
    const { workspaceId, integrationKey } = await app.createWorkspace()
    const results = await ingest({ integrationKey }, [
      author(ADA, "Synthetic Ada"),
      author(BEA, "Synthetic Bea"),
      author(CY, "Synthetic Cy"),
      container(PUBLIC, "public", { name: "general" }),
      container(PRIVATE, "private", { name: "planning" }),
      members(PRIVATE, [ADA, BEA]),
    ])
    expect(statuses(results)).toEqual(["applied", "applied", "applied", "applied", "applied", "applied"])
    return {
      workspaceId,
      integrationKey,
      users: { ada: recordIdOf(results[0])!, bea: recordIdOf(results[1])!, cy: recordIdOf(results[2])! },
      streams: { public: recordIdOf(results[3])!, private: recordIdOf(results[4])! },
    }
  }

  async function messageRow(workspaceId: string, id: string) {
    const result = await app.db.pool.query<{
      stream_id: string
      sequence: string
      author_id: string
      author_type: string
      content_markdown: string
      edited_at: Date | null
      deleted_at: Date | null
      created_at: Date
    }>(sql`
      SELECT stream_id, sequence, author_id, author_type, content_markdown, edited_at, deleted_at, created_at
      FROM messages WHERE workspace_id = ${workspaceId} AND id = ${id}
    `)
    return result.rows[0] ?? null
  }

  /** The message events written for one workspace, in outbox order, reduced to what each case asserts on. */
  async function messageEvents(workspaceId: string) {
    const result = await app.db.pool.query<{ event_type: string; payload: Record<string, any> }>(sql`
      SELECT event_type, payload FROM outbox
      WHERE event_type LIKE 'message:%' AND payload->>'workspaceId' = ${workspaceId}
      ORDER BY id
    `)
    return result.rows.map(({ event_type, payload }) => {
      if (event_type === "message:created") {
        return {
          type: event_type,
          streamId: payload.streamId,
          messageId: payload.event.payload.messageId,
          contentMarkdown: payload.event.payload.contentMarkdown,
          actorId: payload.event.actorId,
          sequence: payload.event.sequence,
        }
      }
      if (event_type === "message:edited") {
        return { type: event_type, streamId: payload.streamId, messageId: payload.event.payload.messageId }
      }
      return { type: event_type, streamId: payload.streamId, messageId: payload.messageId }
    })
  }

  /** The text and search columns of a message row, where a delete must leave nothing of what was said. */
  async function storedText(workspaceId: string, id: string) {
    const result = await app.db.pool.query<{
      content_markdown: string
      content_json: unknown
      search_vector: string
      embedded: boolean
      embedding_source_hash: string | null
      deleted_at: Date | null
    }>(sql`
      SELECT content_markdown, content_json, search_vector::text AS search_vector, embedding IS NOT NULL AS embedded,
             embedding_source_hash, deleted_at
      FROM messages WHERE workspace_id = ${workspaceId} AND id = ${id}
    `)
    return result.rows[0] ?? null
  }

  /** Where `phrase` is still stored for the workspace: its message rows and its message events. */
  async function placesHolding(workspaceId: string, phrase: string) {
    const result = await app.db.pool.query<{ place: string }>(sql`
      SELECT 'messages' AS place FROM messages
      WHERE workspace_id = ${workspaceId} AND to_jsonb(messages)::text LIKE '%' || ${phrase} || '%'
      UNION ALL
      SELECT event_type FROM outbox
      WHERE event_type LIKE 'message:%' AND payload->>'workspaceId' = ${workspaceId}
        AND payload::text LIKE '%' || ${phrase} || '%'
    `)
    return result.rows.map((row) => row.place)
  }

  async function refOf(workspaceId: string, kind: string, externalId: string, source = "slack") {
    const result = await app.db.pool.query<{ record_id: string; state: string; external_version: string }>(sql`
      SELECT record_id, state, external_version FROM ingest_refs
      WHERE workspace_id = ${workspaceId} AND source = ${source} AND kind = ${kind} AND external_id = ${externalId}
    `)
    return result.rows[0] ?? null
  }

  async function memberIds(workspaceId: string, streamId: string) {
    const result = await app.db.pool.query<{ member_id: string }>(sql`
      SELECT member_id FROM stream_members WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}
      ORDER BY member_id
    `)
    return result.rows.map((row) => row.member_id)
  }

  test("1. create, edit, then a late create: the content stays edited, one created and one edited event", async () => {
    const ws = await setUpWorkspace()
    const original = message(PUBLIC, 10, ADA, "first draft")

    const [created] = await ingest(ws, [original])
    const [edited] = await ingest(ws, [edit(original, 20, "edited text")])
    const [late] = await ingest(ws, [original])
    const messageId = recordIdOf(created)!

    expect({ edited, late }).toEqual({
      edited: { index: 0, status: "applied", recordId: messageId },
      late: { index: 0, status: "stale" },
    })
    expect(await messageRow(ws.workspaceId, messageId)).toEqual({
      stream_id: ws.streams.public,
      sequence: String(at(10)),
      author_id: ws.users.ada,
      author_type: "user",
      content_markdown: "edited text",
      edited_at: new Date(isoAt(20)),
      deleted_at: null,
      created_at: new Date(isoAt(10)),
    })
    expect(await messageEvents(ws.workspaceId)).toEqual([
      {
        type: "message:created",
        streamId: ws.streams.public,
        messageId,
        contentMarkdown: "first draft",
        actorId: ws.users.ada,
        sequence: String(at(10)),
      },
      { type: "message:edited", streamId: ws.streams.public, messageId },
    ])
    expect(await refOf(ws.workspaceId, "message", original.externalId)).toEqual({
      record_id: messageId,
      state: "live",
      external_version: String(at(20)),
    })
  })

  test("2. a delete before its create leaves a tombstone: the create is stale and no row exists", async () => {
    const ws = await setUpWorkspace()
    const late = message(PUBLIC, 10, ADA, "never shown")

    const [deleted] = await ingest(ws, [remove(late.externalId, 30)])
    const [create] = await ingest(ws, [late])
    const messageId = recordIdOf(deleted)!

    expect(create).toEqual({ index: 0, status: "stale" })
    expect(await messageRow(ws.workspaceId, messageId)).toBeNull()
    expect(await refOf(ws.workspaceId, "message", late.externalId)).toEqual({
      record_id: messageId,
      state: "deleted",
      external_version: String(at(30)),
    })
    expect(await messageEvents(ws.workspaceId)).toEqual([])
  })

  test("3. a delete wipes the text and embedding; a later upsert with a higher version is stale and restores neither", async () => {
    const ws = await setUpWorkspace()
    const original = message(PUBLIC, 10, ADA, "said once, then taken back")

    const [created] = await ingest(ws, [original])
    const messageId = recordIdOf(created)!
    await app.db.pool.query(sql`
      UPDATE messages SET embedding = array_fill(0.5::real, ARRAY[1536])::vector, embedding_source_hash = 'seeded'
      WHERE workspace_id = ${ws.workspaceId} AND id = ${messageId}
    `)
    expect(await storedText(ws.workspaceId, messageId)).toMatchObject({
      content_markdown: original.markdown,
      embedded: true,
    })

    await ingest(ws, [remove(original.externalId, 20)])
    const eventsAfterDelete = await messageEvents(ws.workspaceId)
    const [upserted] = await ingest(ws, [edit(original, 30, "said again, louder")])

    expect({
      upserted,
      text: await storedText(ws.workspaceId, messageId),
      copies: [
        ...(await placesHolding(ws.workspaceId, "said once")),
        ...(await placesHolding(ws.workspaceId, "said again")),
      ],
      ref: await refOf(ws.workspaceId, "message", original.externalId),
      events: await messageEvents(ws.workspaceId),
    }).toEqual({
      upserted: { index: 0, status: "stale" },
      text: {
        content_markdown: "",
        content_json: { type: "doc", content: [{ type: "paragraph" }] },
        search_vector: "",
        embedded: false,
        embedding_source_hash: null,
        deleted_at: new Date(isoAt(20)),
      },
      copies: [],
      ref: { record_id: messageId, state: "deleted", external_version: String(at(20)) },
      events: eventsAfterDelete,
    })
    expect(eventsAfterDelete).toEqual([
      expect.objectContaining({ type: "message:created", messageId, contentMarkdown: "" }),
      { type: "message:deleted", streamId: ws.streams.public, messageId },
    ])
  })

  test("a delete that arrives after a newer edit still applies, and a re-sent edit is then stale", async () => {
    const ws = await setUpWorkspace()
    const original = message(PUBLIC, 10, ADA, "said once")

    const [created] = await ingest(ws, [original])
    await ingest(ws, [edit(original, 30, "said twice")])
    const [deleted] = await ingest(ws, [remove(original.externalId, 20)])
    const [resent] = await ingest(ws, [edit(original, 30, "said twice")])
    const [again] = await ingest(ws, [remove(original.externalId, 40)])
    const messageId = recordIdOf(created)!

    expect({
      deleted,
      resent,
      again,
      row: await messageRow(ws.workspaceId, messageId),
      ref: await refOf(ws.workspaceId, "message", original.externalId),
      events: (await messageEvents(ws.workspaceId)).map(({ type }) => type),
    }).toEqual({
      deleted: { index: 0, status: "applied", recordId: messageId },
      resent: { index: 0, status: "stale" },
      again: { index: 0, status: "stale" },
      row: expect.objectContaining({ content_markdown: "", deleted_at: new Date(isoAt(20)) }),
      ref: { record_id: messageId, state: "deleted", external_version: String(at(30)) },
      events: ["message:created", "message:edited", "message:deleted"],
    })
  })

  test("5. a members snapshot that drops a user takes the private channel off their accessible streams", async () => {
    const ws = await setUpWorkspace()
    const accessible = async () =>
      [
        ...(await openStreamAccess.listAccessibleStreamIds(app.db.pool, ws.workspaceId, ws.users.bea, [
          ws.streams.private,
          ws.streams.public,
        ])),
      ].sort()

    const before = await accessible()
    const [snapshot] = await ingest(ws, [members(PRIVATE, [ADA], at(5))])
    const [older] = await ingest(ws, [members(PRIVATE, [ADA, BEA], at(1))])

    expect({ before, snapshot, older, after: await accessible() }).toEqual({
      before: [ws.streams.private, ws.streams.public].sort(),
      snapshot: { index: 0, status: "applied", recordId: ws.streams.private },
      older: { index: 0, status: "stale" },
      after: [ws.streams.public],
    })
    expect(await memberIds(ws.workspaceId, ws.streams.private)).toEqual([ws.users.ada])
  })

  test("6. the same batch twice: every op of the second is stale and no event is added", async () => {
    const { workspaceId, integrationKey } = await app.createWorkspace()
    const thread = message(PUBLIC, 10, ADA, "kickoff")
    const batch = [
      author(ADA, "Synthetic Ada"),
      author(BEA, "Synthetic Bea"),
      container(PUBLIC, "public"),
      container(PRIVATE, "private"),
      members(PRIVATE, [ADA, BEA]),
      thread,
      message(PUBLIC, 20, BEA, "reply in thread", { threadParentExternalId: thread.externalId }),
      message(PRIVATE, 30, BEA, "private note"),
      remove(`${PRIVATE}:40`, 50),
    ]

    const first = await ingest({ integrationKey }, batch)
    const eventsAfterFirst = await messageEvents(workspaceId)
    const second = await ingest({ integrationKey }, batch)

    expect(statuses(first)).toEqual(batch.map(() => "applied"))
    expect(statuses(second)).toEqual(batch.map(() => "stale"))
    expect(await messageEvents(workspaceId)).toEqual(eventsAfterFirst)
    expect(eventsAfterFirst.map(({ type }) => type)).toEqual(["message:created", "message:created", "message:created"])
  })

  test("should leave no text in the created event when one batch creates and deletes the same message", async () => {
    const ws = await setUpWorkspace()
    const fleeting = message(PUBLIC, 10, ADA, "gone in one breath")

    const results = await ingest(ws, [fleeting, remove(fleeting.externalId, 20)])

    expect({
      results: statuses(results),
      copies: await placesHolding(ws.workspaceId, "gone in one breath"),
      events: (await messageEvents(ws.workspaceId)).map(({ type }) => type),
    }).toEqual({
      results: ["applied", "applied"],
      copies: [],
      events: ["message:created", "message:deleted"],
    })
  })

  test("should grant no membership or authorship when an external user id is linked in two teams", async () => {
    const ws = await setUpWorkspace()
    await ingest(ws, [author(CY, "Synthetic Cy elsewhere", { externalTeamId: "T0SYNTHOTHER" })])

    const results = await ingest(ws, [
      members(PRIVATE, [ADA, BEA, CY], at(5)),
      message(PRIVATE, 10, CY, "whose words are these"),
    ])

    expect({
      results,
      members: await memberIds(ws.workspaceId, ws.streams.private),
      copies: await placesHolding(ws.workspaceId, "whose words are these"),
    }).toEqual({
      results: [
        { index: 0, status: "rejected", code: "unknown_member" },
        { index: 1, status: "rejected", code: "unknown_author" },
      ],
      members: [ws.users.ada, ws.users.bea].sort(),
      copies: [],
    })
  })

  test("should reject a new message whose orderKey is already held in its stream, in the db or earlier in the batch", async () => {
    const ws = await setUpWorkspace()
    await ingest(ws, [message(PUBLIC, 10, ADA, "first in place")])

    const results = await ingest(ws, [
      message(PUBLIC, 10, BEA, "same place as the stored one", { externalId: `${PUBLIC}:dup-a` }),
      message(PUBLIC, 20, BEA, "takes a new place", { externalId: `${PUBLIC}:dup-b` }),
      message(PUBLIC, 20, CY, "same place as the one before", { externalId: `${PUBLIC}:dup-c` }),
    ])

    expect(results).toEqual([
      { index: 0, status: "rejected", code: "order_key_conflict" },
      { index: 1, status: "applied", recordId: expect.any(String) },
      { index: 2, status: "rejected", code: "order_key_conflict" },
    ])
  })

  test("7. two concurrent batches for one key: one applies, the other is stale", async () => {
    const { workspaceId, integrationKey } = await app.createWorkspace()
    const batch = [author(ADA, "Synthetic Ada"), container(PUBLIC, "public"), message(PUBLIC, 10, ADA, "at once")]

    const [a, b] = await Promise.all([ingest({ integrationKey }, batch), ingest({ integrationKey }, batch)])

    expect([statuses(a!), statuses(b!)].sort()).toEqual([
      ["applied", "applied", "applied"],
      ["stale", "stale", "stale"],
    ])
    expect((await messageEvents(workspaceId)).map(({ type }) => type)).toEqual(["message:created"])
  })

  test("9. deactivation revokes the user's keys and keeps their memberships, so reactivation restores what they read", async () => {
    const ws = await setUpWorkspace()
    const key = await app.personalKeyFor(ws.workspaceId, ws.users.bea)
    const me = async () =>
      (
        await fetch(`${app.baseUrl}/api/v1/workspaces/${ws.workspaceId}/me`, {
          headers: { authorization: `Bearer ${key}` },
        })
      ).status
    const accessible = async (userId: string) => [
      ...(await openStreamAccess.listAccessibleStreamIds(app.db.pool, ws.workspaceId, userId, [ws.streams.private])),
    ]
    const before = await me()

    const deactivated = await ingest(ws, [
      author(BEA, "Synthetic Bea", { deactivated: true, version: at(5) }),
      author(CY, "Synthetic Cy", { deactivated: true, version: at(5) }),
    ])
    const revoked = await app.db.pool.query<{ revoked: boolean }>(sql`
      SELECT revoked_at IS NOT NULL AS revoked FROM personal_keys
      WHERE workspace_id = ${ws.workspaceId} AND user_id = ${ws.users.bea}
    `)
    const whileDeactivated = { me: await me(), keys: revoked.rows }
    const [snapshot] = await ingest(ws, [members(PRIVATE, [ADA, BEA, CY], at(6))])
    const reactivated = await ingest(ws, [
      author(BEA, "Synthetic Bea", { version: at(7) }),
      author(CY, "Synthetic Cy", { version: at(7) }),
    ])
    const [resent] = await ingest(ws, [members(PRIVATE, [ADA, BEA, CY], at(6))])

    expect({
      before,
      deactivated: statuses(deactivated),
      whileDeactivated,
      snapshot: snapshot?.status,
      reactivated: statuses(reactivated),
      resent,
      members: await memberIds(ws.workspaceId, ws.streams.private),
      bea: await accessible(ws.users.bea),
      cy: await accessible(ws.users.cy),
    }).toEqual({
      before: 200,
      deactivated: ["applied", "applied"],
      whileDeactivated: { me: 401, keys: [{ revoked: true }] },
      snapshot: "applied",
      reactivated: ["applied", "applied"],
      resent: { index: 0, status: "stale" },
      members: [ws.users.ada, ws.users.bea, ws.users.cy].sort(),
      bea: [ws.streams.private],
      cy: [ws.streams.private],
    })
  })

  test("an author made guest or external loses their keys: 401 at once and the keys are revoked", async () => {
    const ws = await setUpWorkspace()
    const status = async (key: string) =>
      (
        await fetch(`${app.baseUrl}/api/v1/workspaces/${ws.workspaceId}/me`, {
          headers: { authorization: `Bearer ${key}` },
        })
      ).status
    const adaKey = await app.personalKeyFor(ws.workspaceId, ws.users.ada)
    const beaKey = await app.personalKeyFor(ws.workspaceId, ws.users.bea)
    const before = [await status(adaKey), await status(beaKey)]

    const results = await ingest(ws, [
      author(ADA, "Synthetic Ada", { guest: true, version: at(5) }),
      author(BEA, "Synthetic Bea", { external: true, version: at(5) }),
    ])
    const revoked = await app.db.pool.query<{ user_id: string; revoked: boolean }>(sql`
      SELECT user_id, revoked_at IS NOT NULL AS revoked FROM personal_keys WHERE workspace_id = ${ws.workspaceId}
    `)

    expect({
      before,
      results: statuses(results),
      after: [await status(adaKey), await status(beaKey)],
      keys: Object.fromEntries(revoked.rows.map((row) => [row.user_id, row.revoked])),
    }).toEqual({
      before: [200, 200],
      results: ["applied", "applied"],
      after: [401, 401],
      keys: { [ws.users.ada]: true, [ws.users.bea]: true },
    })
  })

  test("an upsert that moves a message to another container or thread is rejected placement_changed and creates no thread", async () => {
    const ws = await setUpWorkspace()
    const parent = message(PUBLIC, 10, ADA, "parent")
    const reply = message(PUBLIC, 20, BEA, "reply", { threadParentExternalId: parent.externalId })
    const loner = message(PUBLIC, 30, ADA, "top level")
    const created = await ingest(ws, [parent, reply, loner])
    const streamIds = async () =>
      (
        await app.db.pool.query<{ id: string }>(sql`
          SELECT id FROM streams WHERE workspace_id = ${ws.workspaceId} ORDER BY id
        `)
      ).rows.map((row) => row.id)
    const streamsBefore = await streamIds()

    const results = await ingest(ws, [
      { ...edit(loner, 40, "moved channel"), containerExternalId: PRIVATE },
      { ...edit(parent, 40, "moved into a thread"), threadParentExternalId: loner.externalId },
      { ...edit(reply, 40, "moved out of its thread"), threadParentExternalId: null },
    ])

    expect({
      results,
      streams: await streamIds(),
      rows: [
        await messageRow(ws.workspaceId, recordIdOf(created[2])!),
        await messageRow(ws.workspaceId, recordIdOf(created[0])!),
      ].map((row) => row && { stream_id: row.stream_id, content_markdown: row.content_markdown }),
      threadRefForLoner: (await refOf(ws.workspaceId, "thread", loner.externalId)) !== null,
    }).toEqual({
      results: [
        { index: 0, status: "rejected", code: "placement_changed" },
        { index: 1, status: "rejected", code: "placement_changed" },
        { index: 2, status: "rejected", code: "placement_changed" },
      ],
      streams: streamsBefore,
      rows: [
        { stream_id: ws.streams.public, content_markdown: "top level" },
        { stream_id: ws.streams.public, content_markdown: "parent" },
      ],
      threadRefForLoner: false,
    })
  })
})
