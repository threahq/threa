import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import { createModelRegistry } from "@threahq/agent-runtime"
import { buildTranscriptAad, bytesToBase64 } from "@threahq/crypto"
import { AuthorTypes, ENCLAVE_CALLBACK_TOKEN_HEADER, type EnclaveStreamEnvelope } from "@threahq/types"
import { addTestMember, setupIsolatedTestDatabase, withTransaction } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { EventService } from "../../src/features/messaging"
import { StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import {
  E2eStreamActorsRepository,
  E2eStreamsRepository,
  StreamE2eKeyWrapsRepository,
} from "../../src/features/e2e-streams"
import { AISpendGate, WorkspaceAIResidencyPolicy } from "../../src/features/ai-usage"
import {
  EnclaveClaimService,
  EnclaveInvocationsRepository,
  EnclaveRuntimesRepository,
  createEnclaveSessionHandlers,
} from "../../src/features/enclave-runtimes"
import { enclaveInvocationId, enclaveRuntimeId, streamId, userId, workspaceId } from "../../src/lib/id"

const GENERATION = 3

function envelope(): EnclaveStreamEnvelope {
  return { v: 2, keyGeneration: GENERATION, iv: "aXY=", aad: "YWFk" }
}

describe("an enclave turn that completes with a sealed transcript", () => {
  let pool: Pool
  let cleanup: () => Promise<void>

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("enclave_sealed_transcript")
    pool = isolated.pool
    cleanup = isolated.cleanup
  }, 120_000)

  afterAll(async () => cleanup(), 120_000)

  async function claimTurn() {
    const workspace = workspaceId()
    const workosUserId = userId()
    const member = await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: workspace,
        name: "Sealed",
        slug: workspace,
        createdBy: workosUserId,
      })
      return addTestMember(client, workspace, workosUserId)
    })
    const channel = streamId()
    await withTransaction(pool, async (client) => {
      await StreamRepository.insert(client, {
        id: channel,
        workspaceId: workspace,
        type: "channel",
        visibility: "private",
        companionMode: "off",
        createdBy: member.id,
      })
      await StreamMemberRepository.insert(client, workspace, channel, member.id)
    })
    await E2eStreamsRepository.markStreamE2e(pool, {
      streamId: channel,
      workspaceId: workspace,
      ownerUserId: member.id,
      ownerUserKeyId: "ukey_owner",
      currentKeyGeneration: GENERATION,
    })
    await E2eStreamActorsRepository.add(pool, workspace, channel, "enclave", "enclave", null)

    const { message: trigger } = await new EventService(pool).createMessageForPrincipalReturningConversation(
      { kind: "user", userId: member.id },
      {
        workspaceId: workspace,
        streamId: channel,
        authorId: member.id,
        authorType: AuthorTypes.USER,
        contentJson: { type: "doc", content: [] },
        contentMarkdown: "",
        ciphertext: Buffer.from("sealed question"),
        envelope: envelope(),
        e2eVersion: 2,
      }
    )

    const keyId = `eik_${crypto.randomUUID()}`
    await EnclaveRuntimesRepository.registerKey(pool, {
      id: enclaveRuntimeId(),
      instanceId: `inst_${keyId}`,
      keyId,
      publicKey: new Uint8Array(32),
    })
    await StreamE2eKeyWrapsRepository.insertMany(pool, [
      {
        workspaceId: workspace,
        streamId: channel,
        keyGeneration: GENERATION,
        recipientKeyId: keyId,
        recipientKind: "enclave",
        wrapEnc: "ZW5j",
        wrapCt: "Y3Q=",
      },
    ])
    await EnclaveInvocationsRepository.insertPending(pool, {
      id: enclaveInvocationId(),
      workspaceId: workspace,
      streamId: channel,
      rootStreamId: channel,
      messageId: trigger.id,
      triggeredBy: member.id,
    })
    const service = new EnclaveClaimService({
      pool,
      storage: { getObject: async () => Buffer.alloc(0) } as never,
      userPreferencesService: { getPreferences: async () => ({}) } as never,
      spendGate: new AISpendGate({ pool }),
      modelPlacement: {
        modelRegistry: createModelRegistry(),
        aiResidency: new WorkspaceAIResidencyPolicy({ pool }),
        loadModelEntitlements: async () => ({ premiumModels: false, lockedModels: false }),
      },
    })
    const assignment = await service.claimTurn(keyId)
    if (!assignment) throw new Error("expected the enclave to claim the turn")
    return { assignment, channel, trigger }
  }

  async function complete(sessionId: string, callbackToken: string, body: Record<string, unknown>) {
    const handlers = createEnclaveSessionHandlers({
      pool,
      io: { to: () => ({ emit: () => undefined }) } as never,
      eventService: new EventService(pool),
      costService: { recordUsage: async () => undefined } as never,
      modelRegistry: createModelRegistry(),
    })
    const res = { status: () => res, json: () => res, end: () => res } as unknown as Response
    const req = {
      params: { id: sessionId },
      header: (name: string) => (name === ENCLAVE_CALLBACK_TOKEN_HEADER ? callbackToken : undefined),
      body: { messageIds: [], model: "anthropic/claude-sonnet-4.6", ...body },
    } as unknown as Request
    await handlers.complete(req, res)
  }

  async function storedSession(sessionId: string) {
    const result = await pool.query<{
      status: string
      last_seen_sequence: string | null
      sealed_transcript_ciphertext: Buffer | null
      sealed_transcript_envelope: EnclaveStreamEnvelope | null
    }>(
      `SELECT status, last_seen_sequence, sealed_transcript_ciphertext, sealed_transcript_envelope
       FROM agent_sessions WHERE id = $1`,
      [sessionId]
    )
    return result.rows[0]!
  }

  function sealedTranscriptFor(streamIdForSeal: string, sessionIdForSeal: string) {
    return {
      ciphertext: Buffer.from("sealed transcript").toString("base64"),
      envelope: {
        ...envelope(),
        aad: bytesToBase64(
          buildTranscriptAad({
            rootStreamId: streamIdForSeal,
            streamId: streamIdForSeal,
            sessionId: sessionIdForSeal,
            keyGeneration: GENERATION,
          })
        ),
      },
    }
  }

  test("should record the trigger's sequence as seen when the enclave claims the turn", async () => {
    const { assignment, trigger } = await claimTurn()

    expect((await storedSession(assignment.sessionId)).last_seen_sequence).toBe(trigger.sequence.toString())
  })

  test("should store the transcript and the later reported sequence when the seal matches the session", async () => {
    const { assignment, channel, trigger } = await claimTurn()
    const sealed = sealedTranscriptFor(channel, assignment.sessionId)
    const reported = trigger.sequence + 4n

    await complete(assignment.sessionId, assignment.callbackToken, {
      sealedTranscript: sealed,
      lastProcessedSequence: reported.toString(),
    })

    expect(await storedSession(assignment.sessionId)).toEqual({
      status: "completed",
      last_seen_sequence: reported.toString(),
      sealed_transcript_ciphertext: Buffer.from("sealed transcript"),
      sealed_transcript_envelope: sealed.envelope,
    })
  })

  test("should complete the session without the transcript when it was sealed for another session", async () => {
    const { assignment, channel, trigger } = await claimTurn()

    await complete(assignment.sessionId, assignment.callbackToken, {
      sealedTranscript: sealedTranscriptFor(channel, "sess_other"),
    })

    expect(await storedSession(assignment.sessionId)).toEqual({
      status: "completed",
      last_seen_sequence: trigger.sequence.toString(),
      sealed_transcript_ciphertext: null,
      sealed_transcript_envelope: null,
    })
  })
})
