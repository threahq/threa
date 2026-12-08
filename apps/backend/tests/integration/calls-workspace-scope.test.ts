import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { Visibilities } from "@threahq/types"
import { addTestMember, setupTestDatabase, withTransaction } from "./setup"
import { CallRepository, CallService, ENDPOINT_LEASE_TTL_MS } from "../../src/features/calls"
import { FeatureFlagService } from "../../src/features/feature-flags"
import { StreamService } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { callId, callParticipantId, streamId, userId, workspaceId } from "../../src/lib/id"

const MINUTE_MS = 60_000

describe("Calls workspace scope (INV-8)", () => {
  let pool: Pool
  let streams: StreamService
  let calls: CallService

  let wsA: string
  let wsB: string

  beforeAll(async () => {
    pool = await setupTestDatabase()
    streams = new StreamService(pool)
    calls = new CallService({ pool, featureFlagService: new FeatureFlagService(pool) })
    wsA = workspaceId()
    wsB = workspaceId()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function seedCall(wid: string, options: { status?: string; graceDeadline?: Date } = {}) {
    const id = callId()
    await pool.query(
      `INSERT INTO calls (id, workspace_id, stream_id, started_by, status, mode, grace_deadline)
       VALUES ($1, $2, $3, $4, $5, 'video', $6)`,
      [id, wid, streamId(), userId(), options.status ?? "active", options.graceDeadline ?? null]
    )
    return id
  }

  async function seedParticipant(wid: string, call: string, status = "joined") {
    const id = callParticipantId()
    await pool.query(
      `INSERT INTO call_participants (id, workspace_id, call_id, user_id, status) VALUES ($1, $2, $3, $4, $5)`,
      [id, wid, call, userId(), status]
    )
    return id
  }

  async function callRow(id: string) {
    const result = await pool.query<{ workspace_id: string; status: string; roster_version: number }>(
      `SELECT workspace_id, status, roster_version FROM calls WHERE id = $1`,
      [id]
    )
    return result.rows[0]
  }

  test("should grace only the call a (workspace, id) ref names, ignoring a joined participant row from another workspace", async () => {
    const callA = await seedCall(wsA)
    const callB = await seedCall(wsB)
    await seedParticipant(wsB, callA)
    const graceDeadline = new Date(Date.now() + 5 * MINUTE_MS)

    const mismatched = await CallRepository.enterGraceIfEmptyBatch(pool, {
      refs: [{ workspaceId: wsB, callId: callA }],
      graceDeadline,
    })
    const matched = await CallRepository.enterGraceIfEmptyBatch(pool, {
      refs: [{ workspaceId: wsA, callId: callA }],
      graceDeadline,
    })

    expect({
      mismatched,
      matched: matched.map((call) => ({ id: call.id, workspaceId: call.workspaceId, status: call.status })),
      callA: await callRow(callA),
      callB: await callRow(callB),
    }).toEqual({
      mismatched: [],
      matched: [{ id: callA, workspaceId: wsA, status: "empty_grace" }],
      callA: { workspace_id: wsA, status: "empty_grace", roster_version: 0 },
      callB: { workspace_id: wsB, status: "active", roster_version: 0 },
    })
  })

  describe("lease reaper across workspaces", () => {
    async function seedWorkspaceWithCall(label: string) {
      const wid = workspaceId()
      let host = ""
      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wid,
          name: `Calls scope ${label}`,
          slug: `calls-scope-${label}-${wid}`,
          createdBy: wid,
        })
        host = (await addTestMember(client, wid, `host-${label}`)).id
      })
      const channel = await streams.createChannel({
        workspaceId: wid,
        slug: `calls-scope-${label}-${wid}`,
        createdBy: host,
        visibility: Visibilities.PRIVATE,
      })
      const started = await calls.startCall({ workspaceId: wid, streamId: channel.id, userId: host, mode: "video" })
      return { workspaceId: wid, callId: started.call.id }
    }

    test("should grace the lapsed call of every workspace and leave a call whose lease is live untouched", async () => {
      const first = await seedWorkspaceWithCall("reap-a")
      const second = await seedWorkspaceWithCall("reap-b")
      const bystander = await seedWorkspaceWithCall("reap-live")
      await pool.query(
        `UPDATE call_endpoints SET lease_expires_at = now() + interval '1 day' WHERE workspace_id = $1 AND call_id = $2`,
        [bystander.workspaceId, bystander.callId]
      )

      await calls.reapLapsedEndpoints(new Date(Date.now() + ENDPOINT_LEASE_TTL_MS + MINUTE_MS))

      expect({
        first: await CallRepository.findById(pool, first.workspaceId, first.callId),
        second: await CallRepository.findById(pool, second.workspaceId, second.callId),
        bystander: await CallRepository.findById(pool, bystander.workspaceId, bystander.callId),
      }).toEqual({
        first: expect.objectContaining({ id: first.callId, status: "empty_grace", endedReason: "reaped" }),
        second: expect.objectContaining({ id: second.callId, status: "empty_grace", endedReason: "reaped" }),
        bystander: expect.objectContaining({ id: bystander.callId, status: "active" }),
      })
    })
  })
})
