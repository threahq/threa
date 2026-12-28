import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { createModelRegistry } from "@threahq/agent-runtime"
import { AgentSessionStatuses, StreamTypes } from "@threahq/types"
import { setupTestDatabase, setupIsolatedTestDatabase, withTransaction, addTestMember } from "./setup"
import { WorkspaceAIResidencyPolicy } from "../../src/features/ai-usage"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository } from "../../src/features/streams"
import { E2eStreamsRepository, StreamE2eKeyWrapsRepository } from "../../src/features/e2e-streams"
import { MessageRepository } from "../../src/features/messaging"
import { AgentSessionRepository, ARIADNE_AGENT_ID } from "../../src/features/agents"
import {
  ENCLAVE_PENDING_TIMEOUT_ERROR,
  ENCLAVE_RECONNECT_TIMEOUT_ERROR,
} from "../../src/features/enclave-runtimes/claim-service"
import {
  EnclaveClaimService,
  EnclaveRuntimesRepository,
  EnclaveInvocationsRepository,
} from "../../src/features/enclave-runtimes"
import { userId, workspaceId, streamId, messageId, enclaveInvocationId, enclaveRuntimeId } from "../../src/lib/id"

const STALENESS_MS = 2 * 60 * 1000
const EMPTY_DOC = { type: "doc", content: [] }

interface WrapSpec {
  keyGeneration: number
  recipientKeyId: string
}
interface EikSpec {
  keyId: string
  revoked?: boolean
}

describe("findUnservablePending", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function seed(
    params: {
      currentGen: number
      triggerGen: number
      eiks: EikSpec[]
      wraps: WrapSpec[]
    },
    db: Pool = pool
  ): Promise<{ wsId: string; sId: string; ownerId: string; invId: string; triggerId: string }> {
    const wsId = workspaceId()
    let ownerId = userId()
    const sId = streamId()
    const triggerId = messageId()
    const invId = enclaveInvocationId()

    await withTransaction(db, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: wsId,
        name: "Rewrap WS",
        slug: `rewrap-${wsId}`,
        createdBy: ownerId,
      })
      ownerId = (await addTestMember(client, wsId, ownerId)).id
      await StreamRepository.insert(client, {
        id: sId,
        workspaceId: wsId,
        type: StreamTypes.SCRATCHPAD,
        createdBy: ownerId,
      })
      await E2eStreamsRepository.markStreamE2e(client, {
        streamId: sId,
        workspaceId: wsId,
        ownerUserId: ownerId,
        ownerUserKeyId: "e2ek_owner",
        currentKeyGeneration: params.currentGen,
      })
      await MessageRepository.insert(client, {
        workspaceId: wsId,
        id: triggerId,
        streamId: sId,
        sequence: 1n,
        authorId: ownerId,
        authorType: "user",
        contentJson: EMPTY_DOC,
        contentMarkdown: "",
        ciphertext: Buffer.from("cipher:trigger"),
        envelope: { v: 2, keyGeneration: params.triggerGen, iv: "aXY=", aad: "YWFk" },
        e2eVersion: 2,
      })
      for (const eik of params.eiks) {
        await EnclaveRuntimesRepository.registerKey(client, {
          id: enclaveRuntimeId(),
          instanceId: `inst_${eik.keyId}`,
          keyId: eik.keyId,
          publicKey: new Uint8Array(32),
        })
        if (eik.revoked) await EnclaveRuntimesRepository.revoke(client, eik.keyId)
      }
      if (params.wraps.length > 0) {
        await StreamE2eKeyWrapsRepository.insertMany(
          client,
          params.wraps.map((w) => ({
            workspaceId: wsId,
            streamId: sId,
            keyGeneration: w.keyGeneration,
            recipientKeyId: w.recipientKeyId,
            recipientKind: "enclave" as const,
            wrapEnc: Buffer.from("enc").toString("base64"),
            wrapCt: Buffer.from("ct").toString("base64"),
          }))
        )
      }
      await EnclaveInvocationsRepository.insertPending(client, {
        id: invId,
        workspaceId: wsId,
        streamId: sId,
        rootStreamId: sId,
        messageId: triggerId,
        triggeredBy: ownerId,
      })
    })
    return { wsId, sId, ownerId, invId, triggerId }
  }

  function claimService(db: Pool = pool) {
    return new EnclaveClaimService({
      pool: db,
      storage: { getObject: async () => Buffer.alloc(0) } as never,
      userPreferencesService: { getPreferences: async () => ({}) } as never,
      spendGate: { admit: async () => ({ allowed: true }) },
      modelPlacement: {
        modelRegistry: createModelRegistry(),
        aiResidency: new WorkspaceAIResidencyPolicy({ pool: db }),
        loadModelEntitlements: async () => ({ premiumModels: false, lockedModels: false }),
      },
    })
  }

  async function findFor(streamId: string) {
    const rows = await EnclaveInvocationsRepository.findUnservablePending(pool, { stalenessMs: STALENESS_MS })
    return rows.filter((r) => r.rootStreamId === streamId)
  }

  test("surfaces a stuck turn (live EIK, no wrap) paired with the stream owner", async () => {
    const { sId, ownerId, invId } = await seed({
      currentGen: 1,
      triggerGen: 1,
      eiks: [{ keyId: "eik_fresh" }],
      wraps: [],
    })

    const rows = await findFor(sId)
    expect(rows).toEqual([
      {
        id: invId,
        workspaceId: expect.any(String),
        rootStreamId: sId,
        ownerUserId: ownerId,
        createdAt: expect.any(Date),
      },
    ])
  })

  test("requires ONE EIK to cover both gens — coverage split across two EIKs is still unservable", async () => {
    const { sId } = await seed({
      currentGen: 2,
      triggerGen: 1,
      eiks: [{ keyId: "eik_a" }, { keyId: "eik_b" }],
      wraps: [
        { keyGeneration: 1, recipientKeyId: "eik_a" },
        { keyGeneration: 2, recipientKeyId: "eik_b" },
      ],
    })
    expect(await findFor(sId)).toHaveLength(1)
  })
  describe("scoped to one root stream and owner", () => {
    test("should report a stuck root as outstanding only for its own workspace, stream and owner", async () => {
      const { wsId, sId, ownerId, invId } = await seed({
        currentGen: 1,
        triggerGen: 1,
        eiks: [{ keyId: "eik_scoped_stuck" }],
        wraps: [],
      })
      const other = await seed({ currentGen: 1, triggerGen: 1, eiks: [{ keyId: "eik_scoped_other" }], wraps: [] })
      const service = claimService()

      const scoped = await EnclaveInvocationsRepository.findUnservablePending(pool, {
        stalenessMs: STALENESS_MS,
        scope: { workspaceId: wsId, rootStreamId: sId, ownerUserId: ownerId },
      })
      const outstanding = {
        own: await service.isRewrapOutstanding({ workspaceId: wsId, rootStreamId: sId, ownerUserId: ownerId }),
        otherOwner: await service.isRewrapOutstanding({
          workspaceId: wsId,
          rootStreamId: sId,
          ownerUserId: other.ownerId,
        }),
        otherStreamSameWorkspace: await service.isRewrapOutstanding({
          workspaceId: wsId,
          rootStreamId: other.sId,
          ownerUserId: ownerId,
        }),
        otherWorkspace: await service.isRewrapOutstanding({
          workspaceId: other.wsId,
          rootStreamId: sId,
          ownerUserId: ownerId,
        }),
      }

      expect(scoped.map((row) => row.id)).toEqual([invId])
      expect(outstanding).toEqual({
        own: true,
        otherOwner: false,
        otherStreamSameWorkspace: false,
        otherWorkspace: false,
      })
      expect((await findFor(sId)).map((row) => row.id)).toEqual([invId])
      expect((await findFor(other.sId)).map((row) => row.id)).toEqual([other.invId])
    })
  })

  describe("parking a turn no enclave could serve in time", () => {
    async function backdatePending(invId: string, db: Pool = pool): Promise<void> {
      await db.query("UPDATE enclave_invocations SET created_at = NOW() - INTERVAL '16 minutes' WHERE id = $1", [invId])
    }

    async function invocationStatus(invId: string, db: Pool = pool): Promise<string> {
      const result = await db.query<{ status: string }>("SELECT status FROM enclave_invocations WHERE id = $1", [invId])
      return result.rows[0]!.status
    }

    async function sessionEvents(sId: string, db: Pool = pool) {
      const result = await db.query<{ event_type: string; payload: Record<string, unknown> }>(
        "SELECT event_type, payload FROM stream_events WHERE stream_id = $1 AND event_type LIKE 'agent_session:%' ORDER BY sequence",
        [sId]
      )
      return result.rows.map((row) => ({ eventType: row.event_type, payload: row.payload }))
    }

    test("should show a failed turn when the enclave could not be reconnected in time", async () => {
      const { wsId, sId, invId, triggerId } = await seed({
        currentGen: 1,
        triggerGen: 1,
        eiks: [{ keyId: "eik_park_unwrapped" }],
        wraps: [],
      })
      await backdatePending(invId)

      expect(await claimService().claimTurn("eik_park_unwrapped")).toBeNull()

      const session = await AgentSessionRepository.findByTriggerMessage(
        pool,
        wsId,
        triggerId,
        undefined,
        ARIADNE_AGENT_ID
      )
      expect(await invocationStatus(invId)).toBe("parked")
      expect(session).toMatchObject({ status: AgentSessionStatuses.FAILED, error: ENCLAVE_RECONNECT_TIMEOUT_ERROR })
      expect(await sessionEvents(sId)).toEqual([
        {
          eventType: "agent_session:started",
          payload: expect.objectContaining({ sessionId: session!.id, triggerMessageId: triggerId }),
        },
        {
          eventType: "agent_session:failed",
          payload: expect.objectContaining({
            sessionId: session!.id,
            error: ENCLAVE_RECONNECT_TIMEOUT_ERROR,
            failureKind: "enclave_reconnect_timeout",
          }),
        },
      ])
    })

    test("should park with a generic failed turn when the stream's enclave is down rather than unwrapped", async () => {
      const isolated = await setupIsolatedTestDatabase("enclave_outage")
      try {
        const db = isolated.pool
        const { wsId, sId, invId, triggerId } = await seed(
          {
            currentGen: 1,
            triggerGen: 1,
            eiks: [{ keyId: "eik_park_outage" }],
            wraps: [{ keyGeneration: 1, recipientKeyId: "eik_park_outage" }],
          },
          db
        )
        await db.query("UPDATE enclave_runtimes SET last_seen_at = NOW() - INTERVAL '1 hour'")
        await backdatePending(invId, db)

        expect(await claimService(db).claimTurn("eik_park_outage")).toBeNull()

        const session = await AgentSessionRepository.findByTriggerMessage(
          db,
          wsId,
          triggerId,
          undefined,
          ARIADNE_AGENT_ID
        )
        expect(await invocationStatus(invId, db)).toBe("parked")
        expect(session).toMatchObject({ status: AgentSessionStatuses.FAILED, error: ENCLAVE_PENDING_TIMEOUT_ERROR })
        const failed = (await sessionEvents(sId, db)).find((event) => event.eventType === "agent_session:failed")
        expect(failed?.payload).toMatchObject({ sessionId: session!.id, error: ENCLAVE_PENDING_TIMEOUT_ERROR })
        expect(failed?.payload).not.toHaveProperty("failureKind")
      } finally {
        await isolated.cleanup()
      }
    })

    test("should not fail a stale turn when an enclave claims it while the park is waiting", async () => {
      const { wsId, sId, invId, triggerId } = await seed({
        currentGen: 1,
        triggerGen: 1,
        eiks: [{ keyId: "eik_park_race" }],
        wraps: [],
      })
      await backdatePending(invId)

      const claimer = await pool.connect()
      try {
        await claimer.query("BEGIN")
        await claimer.query(
          "UPDATE enclave_invocations SET status = 'claimed', claim_expires_at = NOW() + INTERVAL '60 seconds', attempts = 1 WHERE id = $1",
          [invId]
        )
        const sweep = claimService().claimTurn("eik_park_race")
        const deadline = Date.now() + 10_000
        let parkBlocked = false
        while (!parkBlocked && Date.now() < deadline) {
          const waiting = await pool.query(
            "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%SET status = ''parked'', error_message = $1%'"
          )
          parkBlocked = waiting.rows.length > 0
          if (!parkBlocked) await new Promise((resolve) => setTimeout(resolve, 20))
        }
        await claimer.query("COMMIT")
        expect(parkBlocked).toBe(true)
        expect(await sweep).toBeNull()
      } finally {
        claimer.release()
      }

      expect(await invocationStatus(invId)).toBe("claimed")
      expect(
        await AgentSessionRepository.findByTriggerMessage(pool, wsId, triggerId, undefined, ARIADNE_AGENT_ID)
      ).toBeNull()
      expect(await sessionEvents(sId)).toEqual([])
    })
  })
})
