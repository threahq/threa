import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import { openStreamAccess } from "@threahq/memory"
import { RecordMessageRepository } from "@threahq/record"
import type { IngestOp, IngestOpResult } from "@threahq/types"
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

  test("a message created and deleted in one batch leaves no text in its created event", async () => {
    const ws = await setUpWorkspace()
    const doomed = message(PUBLIC, 10, ADA, "posted and pulled in one go")

    const results = await ingest(ws, [doomed, remove(doomed.externalId, 20)])
    const messageId = recordIdOf(results[0])!

    expect({
      statuses: statuses(results),
      copies: await placesHolding(ws.workspaceId, "posted and pulled"),
      events: await messageEvents(ws.workspaceId),
    }).toEqual({
      statuses: ["applied", "applied"],
      copies: [],
      events: [
        expect.objectContaining({ type: "message:created", messageId, contentMarkdown: "" }),
        { type: "message:deleted", streamId: ws.streams.public, messageId },
      ],
    })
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

  test("an edit that changes the content and a delete each add one to the message's revision; a re-send of the same content adds none", async () => {
    const ws = await setUpWorkspace()
    const original = message(PUBLIC, 10, ADA, "first draft")
    const [created] = await ingest(ws, [original])
    const messageId = recordIdOf(created)!
    const revision = async () =>
      (await RecordMessageRepository.findById(app.db.pool, ws.workspaceId, messageId))?.revision

    const afterCreate = await revision()
    await ingest(ws, [edit(original, 20, "edited text")])
    const afterEdit = await revision()
    await ingest(ws, [edit(original, 30, "edited text")])
    const afterResend = await revision()
    await ingest(ws, [remove(original.externalId, 40)])
    const afterDelete = await revision()

    expect({ afterCreate, afterEdit, afterResend, afterDelete }).toEqual({
      afterCreate: 1,
      afterEdit: 2,
      afterResend: 2,
      afterDelete: 3,
    })
  })

  test("a message's search config is detected from its body on create and re-detected when an edit rewrites it", async () => {
    const ws = await setUpWorkspace()
    const original = message(PUBLIC, 10, ADA, "Jag har skickat fakturorna nu, säg till om något saknas")
    const [created] = await ingest(ws, [original])
    const messageId = recordIdOf(created)!
    const searchConfig = async () =>
      (
        await app.db.pool.query<{ search_config: string | null }>(
          sql`SELECT search_config FROM messages WHERE workspace_id = ${ws.workspaceId} AND id = ${messageId}`
        )
      ).rows[0]?.search_config

    const afterCreate = await searchConfig()
    await ingest(ws, [
      edit(original, 20, "Die Rechnungen sind heute Morgen rausgegangen, sag Bescheid wenn etwas fehlt"),
    ])
    const afterEdit = await searchConfig()

    expect({ afterCreate, afterEdit }).toEqual({ afterCreate: "swedish", afterEdit: "german" })
  })

  test("4. a reply before its parent: the thread's root is the channel, members read it, the parent lands under the same id", async () => {
    const ws = await setUpWorkspace()
    const parent = message(PRIVATE, 10, ADA, "the parent")
    const reply = message(PRIVATE, 20, BEA, "the reply", { threadParentExternalId: parent.externalId })

    const [replied] = await ingest(ws, [reply])
    const thread = await refOf(ws.workspaceId, "thread", parent.externalId)
    const reference = await refOf(ws.workspaceId, "message", parent.externalId)
    const threadRow = await app.db.pool.query(sql`
      SELECT type, visibility, root_stream_id, parent_stream_id, parent_anchor_id, reply_count, created_by
      FROM streams WHERE workspace_id = ${ws.workspaceId} AND id = ${thread!.record_id}
    `)

    expect(replied).toMatchObject({ index: 0, status: "applied" })
    expect(reference).toMatchObject({ state: "reference", external_version: "0" })
    expect(threadRow.rows[0]).toMatchObject({
      type: "thread",
      visibility: "private",
      root_stream_id: ws.streams.private,
      parent_stream_id: ws.streams.private,
      parent_anchor_id: reference!.record_id,
      reply_count: 1,
    })
    expect({
      member: (await openStreamAccess.checkStreamAccess(app.db.pool, thread!.record_id, ws.workspaceId, ws.users.ada))
        ?.id,
      outsider: await openStreamAccess.checkStreamAccess(app.db.pool, thread!.record_id, ws.workspaceId, ws.users.cy),
    }).toEqual({ member: thread!.record_id, outsider: null })

    const [parentLanded] = await ingest(ws, [parent])
    expect(parentLanded).toEqual({ index: 0, status: "applied", recordId: reference!.record_id })
    expect(await messageRow(ws.workspaceId, reference!.record_id)).toMatchObject({
      stream_id: ws.streams.private,
      content_markdown: "the parent",
    })
    expect((await messageEvents(ws.workspaceId)).map(({ type, streamId }) => ({ type, streamId }))).toEqual([
      { type: "message:created", streamId: thread!.record_id },
      { type: "message:created", streamId: ws.streams.private },
    ])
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

  test("8. mentions resolve through identities and refs; an unknown user or channel becomes plain text", async () => {
    const ws = await setUpWorkspace()
    const [mentioned] = await ingest(ws, [
      message(
        PUBLIC,
        10,
        BEA,
        `hi [@Ada](user:${ADA}) and [@Ghost](user:U0SYNTHZ9), see [#general](channel:${PUBLIC}) not [#gone](channel:C0SYNTH99)`
      ),
    ])
    const messageId = recordIdOf(mentioned)!
    const row = await app.db.pool.query<{ content_json: unknown; content_markdown: string }>(sql`
      SELECT content_json, content_markdown FROM messages WHERE workspace_id = ${ws.workspaceId} AND id = ${messageId}
    `)

    expect(row.rows[0]).toEqual({
      content_markdown: `hi [@Ada](user:${ws.users.ada}) and @Ghost, see [#general](channel:${ws.streams.public}) not #gone`,
      content_json: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "hi " },
              { type: "mention", attrs: { id: ws.users.ada, slug: "Ada", mentionType: "user" } },
              { type: "text", text: " and " },
              { type: "text", text: "@Ghost" },
              { type: "text", text: ", see " },
              { type: "channelLink", attrs: { id: ws.streams.public, slug: "general" } },
              { type: "text", text: " not " },
              { type: "text", text: "#gone" },
            ],
          },
        ],
      },
    })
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

  test("user.revoke_keys and source.revoke_keys spare keys minted after the event", async () => {
    const ws = await setUpWorkspace()
    const status = async (key: string) =>
      (
        await fetch(`${app.baseUrl}/api/v1/workspaces/${ws.workspaceId}/me`, {
          headers: { authorization: `Bearer ${key}` },
        })
      ).status
    const adaOld = await app.personalKeyFor(ws.workspaceId, ws.users.ada)
    const beaOld = await app.personalKeyFor(ws.workspaceId, ws.users.bea)
    await Bun.sleep(50)
    const userEventAt = new Date().toISOString()
    await Bun.sleep(50)
    const adaNew = await app.personalKeyFor(ws.workspaceId, ws.users.ada)

    const userRevoke = await ingest(ws, [
      { op: "user.revoke_keys", externalId: ADA, occurredAt: userEventAt },
      { op: "user.revoke_keys", externalId: "U0SYNTHZ9", occurredAt: userEventAt },
    ])
    const afterUserRevoke = [await status(adaOld), await status(adaNew), await status(beaOld)]

    await Bun.sleep(50)
    const sourceEventAt = new Date().toISOString()
    await Bun.sleep(50)
    const beaNew = await app.personalKeyFor(ws.workspaceId, ws.users.bea)
    const sourceRevoke = await ingest(ws, [{ op: "source.revoke_keys", occurredAt: sourceEventAt }])

    expect({
      userRevoke,
      afterUserRevoke,
      sourceRevoke,
      afterSourceRevoke: [await status(adaNew), await status(beaOld), await status(beaNew)],
    }).toEqual({
      userRevoke: [
        { index: 0, status: "applied", recordId: ws.users.ada },
        { index: 1, status: "rejected", code: "unknown_author" },
      ],
      afterUserRevoke: [401, 200, 200],
      sourceRevoke: [{ index: 0, status: "applied", recordId: null }],
      afterSourceRevoke: [401, 401, 200],
    })
  })

  test("containers and authors: the same ops twice are stale, and an older rename is stale", async () => {
    const ws = await setUpWorkspace()
    const renamed = await ingest(ws, [
      container(PUBLIC, "public", { name: "announcements", version: at(10) }),
      author(ADA, "Ada Renamed", { version: at(10) }),
    ])
    const repeated = await ingest(ws, [
      container(PUBLIC, "public", { name: "announcements", version: at(10) }),
      author(ADA, "Ada Renamed", { version: at(10) }),
    ])
    const older = await ingest(ws, [
      container(PUBLIC, "public", { name: "general-old", version: at(5) }),
      author(ADA, "Ada Old", { version: at(5) }),
    ])
    const names = await app.db.pool.query(sql`
      SELECT (SELECT display_name FROM streams WHERE workspace_id = ${ws.workspaceId} AND id = ${ws.streams.public}) AS stream,
             (SELECT name FROM users WHERE workspace_id = ${ws.workspaceId} AND id = ${ws.users.ada}) AS author
    `)

    expect({
      renamed: statuses(renamed),
      repeated: statuses(repeated),
      older: statuses(older),
      names: names.rows[0],
    }).toEqual({
      renamed: ["applied", "applied"],
      repeated: ["stale", "stale"],
      older: ["stale", "stale"],
      names: { stream: "announcements", author: "Ada Renamed" },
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

  test("making a channel private carries its threads along", async () => {
    const ws = await setUpWorkspace()
    const parent = message(PUBLIC, 10, ADA, "parent")
    await ingest(ws, [parent, message(PUBLIC, 20, BEA, "reply", { threadParentExternalId: parent.externalId })])
    await ingest(ws, [container(PUBLIC, "private", { version: at(30) })])
    const thread = await refOf(ws.workspaceId, "thread", parent.externalId)
    const rows = await app.db.pool.query<{ id: string; visibility: string }>(sql`
      SELECT id, visibility FROM streams WHERE workspace_id = ${ws.workspaceId} AND id = ANY(${[ws.streams.public, thread!.record_id]})
      ORDER BY id
    `)

    expect(rows.rows.map((row) => row.visibility)).toEqual(["private", "private"])
  })

  test("an op that cannot apply is rejected with its code while the rest of the batch applies", async () => {
    const ws = await setUpWorkspace()
    const results = await ingest(ws, [
      message(PUBLIC, 10, ADA, "lands"),
      message("C0SYNTH77", 11, ADA, "no such channel"),
      message(PUBLIC, 12, "U0SYNTHZ9", "no such author"),
      members(PRIVATE, [ADA, "U0SYNTHZ9"], at(9)),
      members("C0SYNTH77", [ADA], at(9)),
      message(PUBLIC, 10, BEA, "same position", { externalId: `${PUBLIC}:duplicate` }),
    ])

    expect(results.map((result) => (result.status === "rejected" ? result.code : result.status))).toEqual([
      "applied",
      "unknown_container",
      "unknown_author",
      "unknown_member",
      "unknown_container",
      "order_key_conflict",
    ])
    expect((await messageEvents(ws.workspaceId)).map(({ type }) => type)).toEqual(["message:created"])
    expect(await memberIds(ws.workspaceId, ws.streams.private)).toEqual([ws.users.ada, ws.users.bea].sort())
  })

  test("values the database would refuse or the contract forbids are 400 naming the op index and field", async () => {
    const ws = await setUpWorkspace()
    const fine = message(PUBLIC, 10, ADA, "fine")
    const cases: Array<[string, IngestOp]> = [
      ["version 0", message(PUBLIC, 11, ADA, "zero", { version: 0 })],
      ["a public dm", container("D0SYNTH01", "public", { kind: "dm" })],
      ["NUL in markdown", message(PUBLIC, 12, ADA, "nul \u0000 here")],
      ["NUL in a name", author(CY, "Synthetic \u0000 Cy", { version: at(1) })],
      ["a lone surrogate in markdown", message(PUBLIC, 15, ADA, "lone \uD800 high")],
      ["year 0000", message(PUBLIC, 13, ADA, "ancient", { createdAt: "0000-01-01T00:00:00Z" })],
      ["markdown over 40,000 characters", message(PUBLIC, 14, ADA, "a".repeat(40_001))],
    ]

    const responses: Record<string, unknown> = {}
    for (const [label, op] of cases) {
      const { status, body } = await app.ingest(ws.integrationKey, [fine, op])
      const error = body as unknown as { code?: string; details?: Array<{ path: Array<string | number> }> }
      responses[label] = { status, code: error.code, paths: error.details?.map((issue) => issue.path.join(".")) }
    }

    expect(responses).toEqual({
      "version 0": { status: 400, code: "VALIDATION_ERROR", paths: ["ops.1.version"] },
      "a public dm": { status: 400, code: "VALIDATION_ERROR", paths: ["ops.1.visibility"] },
      "NUL in markdown": { status: 400, code: "VALIDATION_ERROR", paths: ["ops.1.markdown"] },
      "NUL in a name": { status: 400, code: "VALIDATION_ERROR", paths: ["ops.1.name"] },
      "a lone surrogate in markdown": { status: 400, code: "VALIDATION_ERROR", paths: ["ops.1.markdown"] },
      "year 0000": { status: 400, code: "VALIDATION_ERROR", paths: ["ops.1.createdAt"] },
      "markdown over 40,000 characters": { status: 400, code: "VALIDATION_ERROR", paths: ["ops.1.markdown"] },
    })
    expect(await messageEvents(ws.workspaceId)).toEqual([])
  })

  test("a second source's key ingests the external ids slack already used into records of its own", async () => {
    const ws = await setUpWorkspace()
    const fromSlack = message(PUBLIC, 10, ADA, "from slack")
    const [slackMessage] = await ingest(ws, [fromSlack])
    const second = { integrationKey: await app.integrationKeyFor(ws.workspaceId, "synthetic-chat_2") }

    const results = await ingest(second, [
      author(ADA, "Synthetic Ada"),
      container(PUBLIC, "public", { name: "general" }),
      message(PUBLIC, 10, ADA, "from the second source"),
    ])
    const [secondAuthor, secondContainer, secondMessage] = results.map(recordIdOf)

    expect(statuses(results)).toEqual(["applied", "applied", "applied"])
    expect({
      author: secondAuthor === ws.users.ada,
      container: secondContainer === ws.streams.public,
      message: secondMessage === recordIdOf(slackMessage),
    }).toEqual({ author: false, container: false, message: false })
    expect({
      slack: (await refOf(ws.workspaceId, "message", fromSlack.externalId))?.record_id,
      second: (await refOf(ws.workspaceId, "message", fromSlack.externalId, "synthetic-chat_2"))?.record_id,
    }).toEqual({ slack: recordIdOf(slackMessage)!, second: secondMessage! })
    expect({
      slack: (await messageRow(ws.workspaceId, recordIdOf(slackMessage)!))?.content_markdown,
      second: (await messageRow(ws.workspaceId, secondMessage!))?.stream_id,
    }).toEqual({ slack: "from slack", second: secondContainer! })
  })

  test("a source that is not a lowercase name of at most 32 characters is refused at key creation", async () => {
    const invalidSource = { status: 400, code: "INVALID_SOURCE" }
    for (const source of ["", "Slack", "2slack", "slack chat", "slack.bridge", "a".repeat(33)]) {
      await expect(app.memory.keys.createWorkspace({ source })).rejects.toMatchObject(invalidSource)
    }
    expect(await app.memory.keys.createWorkspace({ source: "a".repeat(32) })).toMatchObject({
      workspaceId: expect.stringMatching(/^ws_/),
    })
  })

  test("an invalid body is 400 VALIDATION_ERROR and applies nothing", async () => {
    const ws = await setUpWorkspace()
    const { status, body } = await app.ingest(ws.integrationKey, [
      message(PUBLIC, 10, ADA, "fine"),
      { op: "message.upsert", externalId: "x" } as never,
    ])

    expect({ status, code: (body as unknown as { code: string }).code }).toEqual({
      status: 400,
      code: "VALIDATION_ERROR",
    })
    expect(await messageEvents(ws.workspaceId)).toEqual([])
  })

  test("a body that is not JSON is 400 INVALID_PAYLOAD and one over the limit is 413 PAYLOAD_TOO_LARGE", async () => {
    const ws = await setUpWorkspace()
    const personalKey = await app.personalKeyFor(ws.workspaceId, ws.users.ada)
    const post = async (path: string, key: string, body: string) => {
      const response = await fetch(`${app.baseUrl}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body,
      })
      return { status: response.status, body: await response.json() }
    }

    expect({
      malformed: await post("/api/ingest/v1/batch", ws.integrationKey, "{not json"),
      oversized: await post(
        `/api/v1/workspaces/${ws.workspaceId}/memos/recall`,
        personalKey,
        JSON.stringify({ query: "x".repeat(200_000) })
      ),
    }).toEqual({
      malformed: { status: 400, body: { error: "Request body is not valid JSON", code: "INVALID_PAYLOAD" } },
      oversized: { status: 413, body: { error: "Request body is too large", code: "PAYLOAD_TOO_LARGE" } },
    })
  })
})
