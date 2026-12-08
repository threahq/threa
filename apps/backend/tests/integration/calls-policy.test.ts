import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Pool } from "pg"
import { Visibilities } from "@threahq/types"
import { setupTestDatabase, withTransaction, addTestMember } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { FeatureFlagOverrideRepository, FeatureFlagService } from "../../src/features/feature-flags"
import { StreamService } from "../../src/features/streams"
import { CallService } from "../../src/features/calls"
import { workspaceId as newWorkspaceId } from "../../src/lib/id"

let pool: Pool
let streams: StreamService
let featureFlags: FeatureFlagService

beforeAll(async () => {
  pool = await setupTestDatabase()
  streams = new StreamService(pool)
  featureFlags = new FeatureFlagService(pool)
})

afterAll(async () => pool.end())

const turnIssuer = { issue: async () => ({ iceServers: [], expiresAt: new Date(Date.now() + 60_000).toISOString() }) }

async function scenario(size: number, p2pEnabled: boolean) {
  const workspaceId = newWorkspaceId()
  const userIds: string[] = []
  await withTransaction(pool, async (client) => {
    await WorkspaceRepository.insert(client, {
      id: workspaceId,
      name: "Call policy integration",
      slug: `policy-${workspaceId}`,
      createdBy: workspaceId,
    })
    for (let index = 0; index < size; index++)
      userIds.push((await addTestMember(client, workspaceId, `policy-${index}-${workspaceId}`)).id)
    if (p2pEnabled)
      await FeatureFlagOverrideRepository.replaceForSubject(client, workspaceId, "workspace", workspaceId, {
        callsP2p: "on",
      })
  })
  const stream = await streams.createChannel({
    workspaceId,
    slug: `policy-${workspaceId}`,
    displayName: "Call policy integration",
    createdBy: userIds[0]!,
    visibility: Visibilities.PRIVATE,
    memberIds: userIds.slice(1),
  })
  return { workspaceId, streamId: stream.id, userIds }
}

function admission(workspaceId: string, callId: string, userId: string, index: number) {
  return {
    workspaceId,
    callId,
    userId,
    mediaIncarnation: `inc_${index}`,
    transportCapability: "p2p-v1" as const,
    transferCapability: "transport-transfer-v1" as const,
  }
}

describe("automatic call transport policy on the real schema", () => {
  test("should commit one SFU request before concurrent seventh and eighth retries without ghost admission", async () => {
    const s = await scenario(8, true)
    const service = new CallService({ pool, featureFlagService: featureFlags, turnIssuer })
    const started = await service.startCall({
      ...admission(s.workspaceId, "", s.userIds[0]!, 0),
      streamId: s.streamId,
      mode: "video",
      callsP2pEnabled: true,
      turnConfigured: true,
    })
    for (let index = 1; index < 6; index++)
      await service.joinCall(admission(s.workspaceId, started.call.id, s.userIds[index]!, index))

    const attempts = await Promise.allSettled([
      service.joinCall(admission(s.workspaceId, started.call.id, s.userIds[6]!, 6)),
      service.joinCall(admission(s.workspaceId, started.call.id, s.userIds[7]!, 7)),
    ])
    expect(attempts.map((result) => result.status === "rejected" && (result.reason as { code?: string }).code)).toEqual(
      ["CALL_TRANSPORT_PREPARING", "CALL_TRANSPORT_PREPARING"]
    )

    const beforeCommit = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM call_participants WHERE workspace_id = $1 AND call_id = $2 AND status = 'joined') AS participants,
         (SELECT count(*)::int FROM call_endpoints WHERE workspace_id = $1 AND call_id = $2 AND status IN ('connected','reconnecting')) AS endpoints,
         (SELECT count(*)::int FROM call_transport_transfers WHERE workspace_id = $1 AND call_id = $2) AS transfers,
         (SELECT count(*)::int FROM outbox WHERE event_type = 'call:transport_transfer_changed' AND payload->>'callId' = $2) AS events`,
      [s.workspaceId, started.call.id]
    )
    expect(beforeCommit.rows[0]).toEqual({ participants: 6, endpoints: 6, transfers: 1, events: 1 })

    const transfer = await pool.query(
      `SELECT id, target_generation FROM call_transport_transfers WHERE workspace_id = $1 AND call_id = $2`,
      [s.workspaceId, started.call.id]
    )
    await pool.query(
      `UPDATE calls SET media_transport = 'sfu', transport_generation = $3 WHERE workspace_id = $1 AND id = $2`,
      [s.workspaceId, started.call.id, transfer.rows[0].target_generation]
    )
    await pool.query(`UPDATE call_transport_transfers SET phase = 'completed' WHERE workspace_id = $1 AND id = $2`, [
      s.workspaceId,
      transfer.rows[0].id,
    ])
    await service.joinCall(admission(s.workspaceId, started.call.id, s.userIds[6]!, 6))
    const afterCommit = await pool.query(
      `SELECT count(*)::int AS count FROM call_endpoints WHERE workspace_id = $1 AND call_id = $2 AND status IN ('connected','reconnecting')`,
      [s.workspaceId, started.call.id]
    )
    expect(afterCommit.rows[0]).toEqual({ count: 7 })
  })

  test("should create a fresh admission transfer after a settled failure", async () => {
    const s = await scenario(7, true)
    const service = new CallService({ pool, featureFlagService: featureFlags, turnIssuer })
    const started = await service.startCall({
      ...admission(s.workspaceId, "", s.userIds[0]!, 0),
      streamId: s.streamId,
      mode: "video",
      callsP2pEnabled: true,
      turnConfigured: true,
    })
    for (let index = 1; index < 6; index++)
      await service.joinCall(admission(s.workspaceId, started.call.id, s.userIds[index]!, index))

    await expect(service.joinCall(admission(s.workspaceId, started.call.id, s.userIds[6]!, 6))).rejects.toMatchObject({
      code: "CALL_TRANSPORT_PREPARING",
    })
    await pool.query(
      `UPDATE call_transport_transfers SET phase = 'failed', failure_code = 'TEST_FAILURE', version = version + 1
       WHERE workspace_id = $1 AND call_id = $2`,
      [s.workspaceId, started.call.id]
    )

    await expect(service.joinCall(admission(s.workspaceId, started.call.id, s.userIds[6]!, 7))).rejects.toMatchObject({
      code: "CALL_TRANSPORT_PREPARING",
    })
    expect(
      (
        await pool.query(
          `SELECT generation, phase FROM call_transport_transfers WHERE workspace_id = $1 AND call_id = $2 ORDER BY generation`,
          [s.workspaceId, started.call.id]
        )
      ).rows
    ).toEqual([
      { generation: 2, phase: "failed" },
      { generation: 3, phase: "preparing" },
    ])
  })

  test("should enforce the product cap at 50 on SFU instead of treating seven as full", async () => {
    const s = await scenario(51, false)
    const service = new CallService({ pool, featureFlagService: featureFlags, turnIssuer })
    const started = await service.startCall({
      ...admission(s.workspaceId, "", s.userIds[0]!, 0),
      streamId: s.streamId,
      mode: "video",
      callsP2pEnabled: false,
      turnConfigured: true,
    })
    for (let index = 1; index < 50; index++) {
      await service.joinCall(admission(s.workspaceId, started.call.id, s.userIds[index]!, index))
    }

    await expect(service.joinCall(admission(s.workspaceId, started.call.id, s.userIds[50]!, 50))).rejects.toMatchObject(
      {
        code: "CALL_FULL",
      }
    )
    expect(
      (
        await pool.query(
          `SELECT count(*)::int AS count FROM call_endpoints WHERE workspace_id = $1 AND call_id = $2 AND status IN ('connected','reconnecting')`,
          [s.workspaceId, started.call.id]
        )
      ).rows[0]
    ).toEqual({ count: 50 })
  })

  test("should preserve a 30-second deadline across restart and fence stale deadline identities", async () => {
    const s = await scenario(7, false)
    const service = new CallService({ pool, featureFlagService: featureFlags, turnIssuer })
    const started = await service.startCall({
      ...admission(s.workspaceId, "", s.userIds[0]!, 0),
      streamId: s.streamId,
      mode: "video",
      callsP2pEnabled: false,
      turnConfigured: true,
    })
    const endpoints = [started.endpoint]
    for (let index = 1; index < 7; index++)
      endpoints.push(
        await service
          .joinCall(admission(s.workspaceId, started.call.id, s.userIds[index]!, index))
          .then((r) => r.endpoint)
      )
    await FeatureFlagOverrideRepository.replaceForSubject(pool, s.workspaceId, "workspace", s.workspaceId, {
      callsP2p: "on",
    })
    const before = new Date()
    await service.leaveCall({
      workspaceId: s.workspaceId,
      callId: started.call.id,
      userId: s.userIds[6]!,
      endpointId: endpoints[6]!.id,
    })
    const armed = await pool.query(
      `SELECT eligibility_deadline, eligibility_generation, source_transport_generation, version
       FROM call_transport_policy_states WHERE workspace_id = $1 AND call_id = $2`,
      [s.workspaceId, started.call.id]
    )
    const deadline = new Date(armed.rows[0].eligibility_deadline)
    expect(deadline.getTime() - before.getTime()).toBeGreaterThanOrEqual(29_000)
    expect(deadline.getTime() - before.getTime()).toBeLessThanOrEqual(31_000)

    const restarted = new CallService({ pool, featureFlagService: featureFlags, turnIssuer })
    await restarted.sweepTransportPolicy(new Date(deadline.getTime() - 1))
    expect(
      (
        await pool.query(`SELECT count(*)::int AS count FROM call_transport_transfers WHERE call_id = $1`, [
          started.call.id,
        ])
      ).rows[0]
    ).toEqual({ count: 0 })
    await restarted.sweepTransportPolicy(deadline)
    expect(
      (
        await pool.query(`SELECT cause, actor_type, requested_by FROM call_transport_transfers WHERE call_id = $1`, [
          started.call.id,
        ])
      ).rows
    ).toEqual([{ cause: "automatic_threshold", actor_type: "system", requested_by: null }])

    await pool.query(
      `UPDATE call_transport_policy_states SET eligibility_deadline = NOW() - INTERVAL '1 second', eligibility_generation = eligibility_generation + 1, version = version + 1 WHERE workspace_id = $1 AND call_id = $2`,
      [s.workspaceId, started.call.id]
    )
    await restarted.sweepTransportPolicy(deadline)
    expect(
      (
        await pool.query(`SELECT count(*)::int AS count FROM call_transport_transfers WHERE call_id = $1`, [
          started.call.id,
        ])
      ).rows[0]
    ).toEqual({ count: 1 })
  })

  test("should reconcile removal, takeover, and lease reap without resetting an armed deadline", async () => {
    const s = await scenario(7, false)
    const service = new CallService({ pool, featureFlagService: featureFlags, turnIssuer })
    const started = await service.startCall({
      ...admission(s.workspaceId, "", s.userIds[0]!, 0),
      streamId: s.streamId,
      mode: "video",
      callsP2pEnabled: false,
      turnConfigured: true,
    })
    const endpoints = [started.endpoint]
    for (let index = 1; index < 7; index++)
      endpoints.push(
        await service
          .joinCall(admission(s.workspaceId, started.call.id, s.userIds[index]!, index))
          .then((r) => r.endpoint)
      )
    await FeatureFlagOverrideRepository.replaceForSubject(pool, s.workspaceId, "workspace", s.workspaceId, {
      callsP2p: "on",
    })

    await service.removeParticipant({
      workspaceId: s.workspaceId,
      callId: started.call.id,
      byUserId: s.userIds[0]!,
      targetUserId: s.userIds[6]!,
    })
    const armed = await pool.query(
      `SELECT admitted_count, eligibility_deadline, eligibility_generation FROM call_transport_policy_states WHERE workspace_id = $1 AND call_id = $2`,
      [s.workspaceId, started.call.id]
    )
    expect({
      ...armed.rows[0],
      eligibility_deadline: new Date(armed.rows[0].eligibility_deadline).toISOString(),
    }).toEqual({
      admitted_count: 6,
      eligibility_deadline: new Date(armed.rows[0].eligibility_deadline).toISOString(),
      eligibility_generation: 1,
    })

    await service.joinCall({ ...admission(s.workspaceId, started.call.id, s.userIds[0]!, 70), takeover: true })
    const afterTakeover = await pool.query(
      `SELECT admitted_count, eligibility_deadline, eligibility_generation FROM call_transport_policy_states WHERE workspace_id = $1 AND call_id = $2`,
      [s.workspaceId, started.call.id]
    )
    expect(afterTakeover.rows[0]).toEqual(armed.rows[0])

    const reapAt = new Date()
    await pool.query(`UPDATE call_endpoints SET lease_expires_at = $3 WHERE workspace_id = $1 AND id = $2`, [
      s.workspaceId,
      endpoints[1]!.id,
      reapAt,
    ])
    await service.reapLapsedEndpoints(reapAt)
    const afterReap = await pool.query(
      `SELECT admitted_count, eligibility_deadline, eligibility_generation FROM call_transport_policy_states WHERE workspace_id = $1 AND call_id = $2`,
      [s.workspaceId, started.call.id]
    )
    expect(afterReap.rows[0]).toEqual({
      admitted_count: 5,
      eligibility_deadline: armed.rows[0].eligibility_deadline,
      eligibility_generation: 1,
    })
  })

  test("should reject caller 51 before overriding an explicit P2P hold", async () => {
    const s = await scenario(51, false)
    const service = new CallService({ pool, featureFlagService: featureFlags, turnIssuer })
    const started = await service.startCall({
      ...admission(s.workspaceId, "", s.userIds[0]!, 0),
      streamId: s.streamId,
      mode: "video",
      callsP2pEnabled: false,
      turnConfigured: true,
    })
    for (let index = 1; index < 50; index++)
      await service.joinCall(admission(s.workspaceId, started.call.id, s.userIds[index]!, index))
    await pool.query(`UPDATE calls SET media_transport = 'p2p' WHERE workspace_id = $1 AND id = $2`, [
      s.workspaceId,
      started.call.id,
    ])
    await pool.query(
      `UPDATE call_transport_policy_states
       SET explicit_hold_target = 'p2p', explicit_hold_admitted_count = 50
       WHERE workspace_id = $1 AND call_id = $2`,
      [s.workspaceId, started.call.id]
    )

    await expect(service.joinCall(admission(s.workspaceId, started.call.id, s.userIds[50]!, 50))).rejects.toMatchObject(
      {
        code: "CALL_FULL",
      }
    )
    expect(
      (
        await pool.query(
          `SELECT
             (SELECT count(*)::int FROM call_transport_transfers WHERE workspace_id = $1 AND call_id = $2) AS transfers,
             (SELECT count(*)::int FROM outbox WHERE event_type = 'call:transport_transfer_changed' AND payload->>'callId' = $2) AS events,
             (SELECT explicit_hold_target FROM call_transport_policy_states WHERE workspace_id = $1 AND call_id = $2) AS hold`,
          [s.workspaceId, started.call.id]
        )
      ).rows[0]
    ).toEqual({ transfers: 0, events: 0, hold: "p2p" })
  })

  test("should replace a capable endpoint at six without treating the takeover as seventh admission", async () => {
    const s = await scenario(6, true)
    const service = new CallService({ pool, featureFlagService: featureFlags, turnIssuer })
    const started = await service.startCall({
      ...admission(s.workspaceId, "", s.userIds[0]!, 0),
      streamId: s.streamId,
      mode: "video",
      callsP2pEnabled: true,
      turnConfigured: true,
    })
    for (let index = 1; index < 6; index++)
      await service.joinCall(admission(s.workspaceId, started.call.id, s.userIds[index]!, index))

    const takeover = await service.joinCall({
      ...admission(s.workspaceId, started.call.id, s.userIds[0]!, 6),
      takeover: true,
    })
    expect({ supersededEndpointId: takeover.supersededEndpointId, endpointId: takeover.endpoint.id }).toEqual({
      supersededEndpointId: started.endpoint.id,
      endpointId: takeover.endpoint.id,
    })
    expect(
      (
        await pool.query(
          `SELECT
             (SELECT count(*)::int FROM call_endpoints WHERE workspace_id = $1 AND call_id = $2 AND status IN ('connected','reconnecting')) AS endpoints,
             (SELECT count(*)::int FROM call_transport_transfers WHERE workspace_id = $1 AND call_id = $2) AS transfers`,
          [s.workspaceId, started.call.id]
        )
      ).rows[0]
    ).toEqual({ endpoints: 6, transfers: 0 })
  })
})
