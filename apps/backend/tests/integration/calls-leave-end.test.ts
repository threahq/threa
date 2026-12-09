import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { Visibilities } from "@threahq/types"
import { setupTestDatabase, withTransaction, addTestMember } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { FeatureFlagService } from "../../src/features/feature-flags"
import { StreamService } from "../../src/features/streams"
import { CallService, CallRepository } from "../../src/features/calls"
import { workspaceId as newWorkspaceId } from "../../src/lib/id"

let pool: Pool
let streams: StreamService
let calls: CallService

beforeAll(async () => {
  pool = await setupTestDatabase()
  streams = new StreamService(pool)
  calls = new CallService({ pool, featureFlagService: new FeatureFlagService(pool) })
})

afterAll(async () => {
  await pool.end()
})

interface Scenario {
  workspaceId: string
  streamId: string
  aUserId: string
  bUserId: string
}

async function seedScenario(label: string): Promise<Scenario> {
  const workspaceId = newWorkspaceId()
  let aUserId = ""
  let bUserId = ""
  await withTransaction(pool, async (client) => {
    await WorkspaceRepository.insert(client, {
      id: workspaceId,
      name: `Calls ${label}`,
      slug: `calls-${label}-${workspaceId}`,
      createdBy: workspaceId,
    })
    aUserId = (await addTestMember(client, workspaceId, `a-${label}`)).id
    bUserId = (await addTestMember(client, workspaceId, `b-${label}`)).id
  })
  const channel = await streams.createChannel({
    workspaceId,
    slug: `calls-${label}-${workspaceId}`,
    displayName: `Calls ${label}`,
    createdBy: aUserId,
    visibility: Visibilities.PRIVATE,
    memberIds: [bUserId],
  })
  return { workspaceId, streamId: channel.id, aUserId, bUserId }
}

async function callEndedRows(callId: string): Promise<Array<{ callId: string; streamId: string }>> {
  const res = await pool.query<{ payload: { callId: string; streamId: string } }>(
    `SELECT payload FROM outbox WHERE event_type = 'stream:call_ended' AND payload->>'callId' = $1`,
    [callId]
  )
  return res.rows.map((r) => r.payload)
}

describe("calls — explicit last-leave ends promptly (fix/calls-auto-end)", () => {
  test("leaveCall by the last participant ends the call in-tx and writes stream:call_ended", async () => {
    const s = await seedScenario("leavecall")
    const started = await calls.startCall({
      workspaceId: s.workspaceId,
      streamId: s.streamId,
      userId: s.aUserId,
      mode: "video",
    })

    await calls.leaveCall({
      workspaceId: s.workspaceId,
      callId: started.call.id,
      userId: s.aUserId,
      endpointId: started.endpoint.id,
    })

    const ended = await CallRepository.findById(pool, s.workspaceId, started.call.id)
    expect(ended).toMatchObject({ status: "ended", endedReason: "completed" })
    expect(ended?.endedAt).not.toBeNull()

    const rows = await callEndedRows(started.call.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ callId: started.call.id, streamId: s.streamId })
  })

  test("concurrent double last-leave ends exactly once, no error on the loser", async () => {
    const s = await seedScenario("doubleleave")
    const started = await calls.startCall({
      workspaceId: s.workspaceId,
      streamId: s.streamId,
      userId: s.aUserId,
      mode: "video",
    })

    const results = await Promise.allSettled([
      calls.leaveCallAsUser({ workspaceId: s.workspaceId, callId: started.call.id, userId: s.aUserId }),
      calls.leaveCallAsUser({ workspaceId: s.workspaceId, callId: started.call.id, userId: s.aUserId }),
    ])
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"])

    const ended = await CallRepository.findById(pool, s.workspaceId, started.call.id)
    expect(ended?.status).toBe("ended")
    expect(await callEndedRows(started.call.id)).toHaveLength(1)
  })

  test("should return without emitting participants_changed or bumping the roster when leaving an ended call", async () => {
    const s = await seedScenario("leaveended")
    const started = await calls.startCall({
      workspaceId: s.workspaceId,
      streamId: s.streamId,
      userId: s.aUserId,
      mode: "video",
    })
    await calls.leaveCallAsUser({ workspaceId: s.workspaceId, callId: started.call.id, userId: s.aUserId })
    const participantsChangedIds = async () => {
      const res = await pool.query<{ id: string }>(
        `SELECT id::text FROM outbox WHERE event_type = 'call:participants_changed' AND payload->>'callId' = $1`,
        [started.call.id]
      )
      return res.rows.map((r) => r.id)
    }
    const endedCall = await CallRepository.findById(pool, s.workspaceId, started.call.id)
    const eventsAfterEnd = await participantsChangedIds()

    const result = await calls.leaveCallAsUser({
      workspaceId: s.workspaceId,
      callId: started.call.id,
      userId: s.aUserId,
    })

    expect({
      returned: result.call.status,
      rosterVersion: (await CallRepository.findById(pool, s.workspaceId, started.call.id))?.rosterVersion,
      events: await participantsChangedIds(),
    }).toEqual({ returned: "ended", rosterVersion: endedCall?.rosterVersion, events: eventsAfterEnd })
  })
})
