import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import { findMemoryModeStream, isMemoryAutomationOn } from "@threahq/record"
import type { IngestOp, IngestOpResult } from "@threahq/types"
import { IngestRepository } from "../../src/ingest/repository"
import { startMemoryTestApp, type MemoryTestApp } from "../app"
import { at, author, container, members, message, remove } from "../ingest-ops"

const ADA = "U0SYNTHA1"
const BEA = "U0SYNTHB2"
const CY = "U0SYNTHC3"
const PUBLIC = "C0SYNTH01"
const PRIVATE = "C0SYNTH02"
const SHARED = "C0SYNTH04"
const DM = "D0SYNTH01"
const GROUP = "G0SYNTH01"

const recordIdOf = (result: IngestOpResult | undefined) => (result?.status === "applied" ? result.recordId : null)

describe("channel memory switch", () => {
  let app: MemoryTestApp

  beforeAll(async () => {
    app = await startMemoryTestApp("channels")
  })

  afterAll(async () => {
    await app?.stop()
  })

  async function ingest(integrationKey: string, ops: IngestOp[]) {
    const { status, body } = await app.ingest(integrationKey, ops)
    expect(status).toBe(200)
    return body.results
  }

  /**
   * Three people; a public channel, a private one of Ada and Bea, a channel shared with another organization, a dm of
   * Ada and Bea, and a group dm of all three.
   */
  async function setUpWorkspace() {
    const { workspaceId, integrationKey } = await app.createWorkspace()
    const results = await ingest(integrationKey, [
      author(ADA, "Synthetic Ada"),
      author(BEA, "Synthetic Bea"),
      author(CY, "Synthetic Cy"),
      container(PUBLIC, "public", { name: "general" }),
      container(PRIVATE, "private", { name: "planning" }),
      container(SHARED, "public", { name: "partners", external: true }),
      container(DM, "private", { kind: "dm", name: null }),
      container(GROUP, "private", { kind: "group_dm", name: null }),
      members(PRIVATE, [ADA, BEA]),
      members(DM, [ADA, BEA]),
      members(GROUP, [ADA, BEA, CY]),
    ])
    const [ada, bea, cy, pub, priv, shared, dm, group] = results.map(recordIdOf) as string[]
    return {
      workspaceId,
      integrationKey,
      users: { ada: ada!, bea: bea!, cy: cy! },
      streams: { public: pub!, private: priv!, shared: shared!, dm: dm!, group: group! },
      keys: {
        ada: await app.personalKeyFor(workspaceId, ada!),
        cy: await app.personalKeyFor(workspaceId, cy!),
      },
    }
  }

  async function memoryMode(workspaceId: string, streamId: string) {
    const result = await app.db.pool.query<{ memory_mode: string }>(sql`
      SELECT memory_mode FROM streams WHERE workspace_id = ${workspaceId} AND id = ${streamId}
    `)
    return result.rows[0]?.memory_mode ?? null
  }

  async function messageIdsIn(workspaceId: string, externalIds: string[]) {
    const result = await app.db.pool.query<{ external_id: string }>(sql`
      SELECT r.external_id FROM ingest_refs r
      JOIN messages m ON m.workspace_id = r.workspace_id AND m.id = r.record_id
      WHERE r.workspace_id = ${workspaceId} AND r.kind = 'message' AND r.external_id = ANY(${externalIds})
      ORDER BY r.external_id
    `)
    return result.rows.map((row) => row.external_id)
  }

  async function governingOn(workspaceId: string, streamId: string) {
    return isMemoryAutomationOn(await findMemoryModeStream(app.db.pool, workspaceId, streamId))
  }

  test("an external container starts off and every other starts on", async () => {
    const ws = await setUpWorkspace()
    expect({
      public: await memoryMode(ws.workspaceId, ws.streams.public),
      shared: await memoryMode(ws.workspaceId, ws.streams.shared),
      dm: await memoryMode(ws.workspaceId, ws.streams.dm),
      offList: (await app.offContainers(ws.integrationKey)).body,
    }).toEqual({ public: "auto", shared: "off", dm: "auto", offList: { externalIds: [SHARED] } })
  })

  test("a container that becomes external is switched off; one a person turned on stays on through later upserts", async () => {
    const ws = await setUpWorkspace()
    await ingest(ws.integrationKey, [container(PUBLIC, "public", { name: "general", external: true, version: at(5) })])
    const turnedOn = await app.query(ws.keys.ada, "PATCH", ws.workspaceId, `/channels/${ws.streams.shared}`, {
      memoryMode: "auto",
    })
    await ingest(ws.integrationKey, [
      container(SHARED, "public", { name: "partners-renamed", external: true, version: at(10) }),
    ])
    await ingest(ws.integrationKey, [
      container(SHARED, "public", { name: "partners", external: true, version: at(20) }),
    ])

    expect({
      becameExternal: await memoryMode(ws.workspaceId, ws.streams.public),
      turnedOn: { status: turnedOn.status, memoryMode: turnedOn.body.data.memoryMode },
      afterUpserts: await memoryMode(ws.workspaceId, ws.streams.shared),
    }).toEqual({ becameExternal: "off", turnedOn: { status: 200, memoryMode: "auto" }, afterUpserts: "auto" })
  })

  test("a message into an off container, or a thread under it, is refused container_off and stores nothing; a delete still applies", async () => {
    const ws = await setUpWorkspace()
    const parent = message(PUBLIC, 10, ADA, "parent")
    const reply = message(PUBLIC, 11, BEA, "first reply", { threadParentExternalId: parent.externalId })
    expect((await ingest(ws.integrationKey, [parent, reply])).map((result) => result.status)).toEqual([
      "applied",
      "applied",
    ])
    await app.query(ws.keys.ada, "PATCH", ws.workspaceId, `/channels/${ws.streams.public}`, { memoryMode: "off" })

    const topLevel = message(PUBLIC, 20, ADA, "while off")
    const lateReply = message(PUBLIC, 21, BEA, "reply while off", { threadParentExternalId: parent.externalId })
    const inShared = message(SHARED, 22, ADA, "shared while off")
    const refused = await ingest(ws.integrationKey, [topLevel, lateReply, inShared])
    const deleted = await ingest(ws.integrationKey, [remove(reply.externalId, 30)])
    const deletedAt = await app.db.pool.query<{ deleted_at: Date | null }>(sql`
      SELECT m.deleted_at FROM messages m
      JOIN ingest_refs r ON r.workspace_id = m.workspace_id AND r.record_id = m.id
      WHERE r.workspace_id = ${ws.workspaceId} AND r.kind = 'message' AND r.external_id = ${reply.externalId}
    `)

    expect({
      refused,
      stored: await messageIdsIn(ws.workspaceId, [topLevel.externalId, lateReply.externalId, inShared.externalId]),
      deleted: deleted.map((result) => result.status),
      replyDeleted: deletedAt.rows[0]?.deleted_at !== null,
    }).toEqual({
      refused: [
        { index: 0, status: "rejected", code: "container_off" },
        { index: 1, status: "rejected", code: "container_off" },
        { index: 2, status: "rejected", code: "container_off" },
      ],
      stored: [],
      deleted: ["applied"],
      replyDeleted: true,
    })
  })

  test("a reply to a thread under an off container that names an on container is refused placement_changed and stores nothing", async () => {
    const ws = await setUpWorkspace()
    const parent = message(PUBLIC, 10, ADA, "parent")
    await ingest(ws.integrationKey, [
      parent,
      message(PUBLIC, 11, BEA, "first reply", { threadParentExternalId: parent.externalId }),
    ])
    const laterReply = message(PUBLIC, 12, ADA, "second reply", { threadParentExternalId: parent.externalId })
    const accepted = await ingest(ws.integrationKey, [laterReply])
    await app.query(ws.keys.ada, "PATCH", ws.workspaceId, `/channels/${ws.streams.public}`, { memoryMode: "off" })

    const viaAnother = message(PRIVATE, 20, BEA, "reply while off", { threadParentExternalId: parent.externalId })
    const refused = await ingest(ws.integrationKey, [viaAnother])

    expect({
      accepted: accepted.map((result) => result.status),
      refused,
      stored: await messageIdsIn(ws.workspaceId, [laterReply.externalId, viaAnother.externalId]),
    }).toEqual({
      accepted: ["applied"],
      refused: [{ index: 0, status: "rejected", code: "placement_changed" }],
      stored: [laterReply.externalId],
    })
  })

  test("a switch to off returns only after a batch that read the container as on has committed", async () => {
    const ws = await setUpWorkspace()
    let answered = false
    const switchIsWaiting = async () => {
      while (!answered) {
        const waiting = await app.db.pool.query(sql`
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%UPDATE streams%'
        `)
        if (waiting.rows.length > 0) return "waiting"
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      return "answered"
    }

    const batch = await app.db.pool.connect()
    try {
      await batch.query("BEGIN")
      const read = await IngestRepository.lockMemoryModes(batch, ws.workspaceId, [ws.streams.public])
      const switched = app
        .query(ws.keys.ada, "PATCH", ws.workspaceId, `/channels/${ws.streams.public}`, { memoryMode: "off" })
        .then((response) => ({ status: response.status, memoryMode: response.body.data.memoryMode }))
        .finally(() => {
          answered = true
        })
      const beforeCommit = await switchIsWaiting()
      await batch.query("COMMIT")

      expect({ read: [...read], beforeCommit, switched: await switched }).toEqual({
        read: [[ws.streams.public, "auto"]],
        beforeCommit: "waiting",
        switched: { status: 200, memoryMode: "off" },
      })
    } finally {
      batch.release()
    }
  })

  test("the off list holds only the key's own workspace and source", async () => {
    const ws = await setUpWorkspace()
    const otherSource = await app.integrationKeyFor(ws.workspaceId, "chatsynth")
    await ingest(otherSource, [container("X0SYNTH01", "public", { name: "elsewhere", external: true })])
    const other = await app.createWorkspace()
    await ingest(other.integrationKey, [container("C0SYNTH09", "public", { name: "other", external: true })])

    expect({
      slack: (await app.offContainers(ws.integrationKey)).body,
      otherSource: (await app.offContainers(otherSource)).body,
      otherWorkspace: (await app.offContainers(other.integrationKey)).body,
      personalKey: (await app.offContainers(ws.keys.ada)).status,
    }).toEqual({
      slack: { externalIds: [SHARED] },
      otherSource: { externalIds: ["X0SYNTH01"] },
      otherWorkspace: { externalIds: ["C0SYNTH09"] },
      personalKey: 403,
    })
  })

  test("the list holds what the caller can access: member of a private one, any public one, never a non-member's", async () => {
    const ws = await setUpWorkspace()
    const channel = (id: string, kind: string, name: string | null, visibility: string, extra = {}) => ({
      id,
      kind,
      name,
      visibility,
      external: false,
      memoryMode: "auto",
      memberNames: [],
      ...extra,
    })
    const pub = channel(ws.streams.public, "channel", "general", "public")
    const shared = channel(ws.streams.shared, "channel", "partners", "public", { external: true, memoryMode: "off" })

    expect({
      ada: (await app.query(ws.keys.ada, "GET", ws.workspaceId, "/channels")).body,
      cy: (await app.query(ws.keys.cy, "GET", ws.workspaceId, "/channels")).body,
    }).toEqual({
      ada: {
        data: [
          pub,
          shared,
          channel(ws.streams.private, "channel", "planning", "private"),
          channel(ws.streams.dm, "dm", null, "private", { memberNames: ["Synthetic Bea"] }),
          channel(ws.streams.group, "group_dm", null, "private", { memberNames: ["Synthetic Bea", "Synthetic Cy"] }),
        ],
      },
      cy: {
        data: [
          pub,
          shared,
          channel(ws.streams.group, "group_dm", null, "private", { memberNames: ["Synthetic Ada", "Synthetic Bea"] }),
        ],
      },
    })
  })

  test("a deactivated member is left out of a dm's names and back in them once reactivated", async () => {
    const ws = await setUpWorkspace()
    const namesOf = async () => {
      const { body } = await app.query(ws.keys.ada, "GET", ws.workspaceId, "/channels")
      const listed = body.data as Array<{ id: string; memberNames: string[] }>
      return listed.filter((c) => c.id === ws.streams.dm || c.id === ws.streams.group).map((c) => c.memberNames)
    }

    await ingest(ws.integrationKey, [author(BEA, "Synthetic Bea", { deactivated: true, version: at(5) })])
    const deactivated = await namesOf()
    await ingest(ws.integrationKey, [author(BEA, "Synthetic Bea", { version: at(6) })])

    expect({ deactivated, reactivated: await namesOf() }).toEqual({
      deactivated: [[], ["Synthetic Cy"]],
      reactivated: [["Synthetic Bea"], ["Synthetic Bea", "Synthetic Cy"]],
    })
  })

  test("PATCH by someone without access is 404 and changes nothing; with access it flips what the memo gate reads", async () => {
    const ws = await setUpWorkspace()
    const parent = message(PRIVATE, 10, ADA, "parent")
    await ingest(ws.integrationKey, [
      parent,
      message(PRIVATE, 11, BEA, "reply", { threadParentExternalId: parent.externalId }),
    ])
    const thread = await app.db.pool.query<{ record_id: string }>(sql`
      SELECT record_id FROM ingest_refs
      WHERE workspace_id = ${ws.workspaceId} AND kind = 'thread' AND external_id = ${parent.externalId}
    `)
    const threadId = thread.rows[0]!.record_id
    const path = `/channels/${ws.streams.private}`

    const byOutsider = await app.query(ws.keys.cy, "PATCH", ws.workspaceId, path, { memoryMode: "off" })
    const unknown = await app.query(ws.keys.ada, "PATCH", ws.workspaceId, "/channels/stream_synthetic", {
      memoryMode: "off",
    })
    const invalid = await app.query(ws.keys.ada, "PATCH", ws.workspaceId, path, { memoryMode: "paused" })
    const afterRefusals = await governingOn(ws.workspaceId, threadId)
    const off = await app.query(ws.keys.ada, "PATCH", ws.workspaceId, path, { memoryMode: "off" })
    const afterOff = await governingOn(ws.workspaceId, threadId)
    const on = await app.query(ws.keys.ada, "PATCH", ws.workspaceId, path, { memoryMode: "auto" })

    expect({
      byOutsider: { status: byOutsider.status, code: byOutsider.body.code },
      unknown: { status: unknown.status, code: unknown.body.code },
      invalid: { status: invalid.status, code: invalid.body.code },
      afterRefusals,
      off: off.body,
      afterOff,
      afterOn: { status: on.status, gate: await governingOn(ws.workspaceId, threadId) },
    }).toEqual({
      byOutsider: { status: 404, code: "NOT_FOUND" },
      unknown: { status: 404, code: "NOT_FOUND" },
      invalid: { status: 400, code: "VALIDATION_ERROR" },
      afterRefusals: true,
      off: {
        data: {
          id: ws.streams.private,
          kind: "channel",
          name: "planning",
          visibility: "private",
          external: false,
          memoryMode: "off",
          memberNames: [],
        },
      },
      afterOff: false,
      afterOn: { status: 200, gate: true },
    })
  })
})
