import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { createModelRegistry } from "@threahq/agent-runtime"
import { AuthorTypes, type EnclaveStreamEnvelope } from "@threahq/types"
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
} from "../../src/features/enclave-runtimes"
import { enclaveInvocationId, enclaveRuntimeId, streamId, userId, workspaceId } from "../../src/lib/id"

const GENERATION = 3

function envelope(): EnclaveStreamEnvelope {
  return { v: 2, keyGeneration: GENERATION, iv: "aXY=", aad: "YWFk" }
}

describe("an enclave turn in an encrypted thread", () => {
  let pool: Pool
  let cleanup: () => Promise<void>

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("enclave_thread_opening")
    pool = isolated.pool
    cleanup = isolated.cleanup
  }, 120_000)

  afterAll(async () => cleanup(), 120_000)

  async function seedEncryptedChannel() {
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
    await markE2e(workspace, channel, member.id)
    return { workspace, memberId: member.id, channel }
  }

  async function markE2e(workspace: string, stream: string, ownerId: string) {
    await E2eStreamsRepository.markStreamE2e(pool, {
      streamId: stream,
      workspaceId: workspace,
      ownerUserId: ownerId,
      ownerUserKeyId: "ukey_owner",
      currentKeyGeneration: GENERATION,
    })
    await E2eStreamActorsRepository.add(pool, workspace, stream, "enclave", "enclave", null)
  }

  async function sealedMessage(workspace: string, stream: string, authorId: string, sealedText: string) {
    const { message } = await new EventService(pool).createMessageForPrincipalReturningConversation(
      { kind: "user", userId: authorId },
      {
        workspaceId: workspace,
        streamId: stream,
        authorId,
        authorType: AuthorTypes.USER,
        contentJson: { type: "doc", content: [] },
        contentMarkdown: "",
        ciphertext: Buffer.from(sealedText),
        envelope: envelope(),
        e2eVersion: 2,
      }
    )
    return message
  }

  async function claimFirstThreadReply(options: { revokeKey?: boolean } = {}) {
    const { workspace, memberId, channel } = await seedEncryptedChannel()
    const opening = await sealedMessage(workspace, channel, memberId, "sealed opening")
    const thread = streamId()
    await withTransaction(pool, async (client) => {
      await StreamRepository.insert(client, {
        id: thread,
        workspaceId: workspace,
        type: "thread",
        visibility: "private",
        companionMode: "off",
        parentStreamId: channel,
        parentAnchorId: opening.id,
        rootStreamId: channel,
        createdBy: memberId,
      })
      await StreamMemberRepository.insert(client, workspace, thread, memberId)
    })
    await markE2e(workspace, thread, memberId)
    const reply = await sealedMessage(workspace, thread, memberId, "sealed first reply")

    const keyId = `eik_${crypto.randomUUID()}`
    await EnclaveRuntimesRepository.registerKey(pool, {
      id: enclaveRuntimeId(),
      instanceId: `inst_${keyId}`,
      keyId,
      publicKey: new Uint8Array(32),
    })
    if (options.revokeKey) await EnclaveRuntimesRepository.revoke(pool, keyId)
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
      streamId: thread,
      rootStreamId: channel,
      messageId: reply.id,
      triggeredBy: memberId,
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
    return service.claimTurn(keyId)
  }

  test("should hand the enclave the thread's opening, still sealed, on the thread's first reply", async () => {
    const assignment = await claimFirstThreadReply()

    expect(assignment).toMatchObject({
      history: [],
      threadOpening: {
        ciphertext: Buffer.from("sealed opening").toString("base64"),
        envelope: envelope(),
        messageId: expect.stringMatching(/^msg_/),
        authorId: expect.stringMatching(/^usr_/),
        authorType: "user",
      },
      prompt: { ciphertext: Buffer.from("sealed first reply").toString("base64") },
    })
  })

  test("should build the thread section when the trigger is a thread reply", async () => {
    const assignment = await claimFirstThreadReply()

    expect(assignment?.systemVolatile).toContain(
      "## Context\n\nYou are in a thread. This is a focused thread branching from a parent conversation."
    )
    expect(assignment?.systemVolatile).not.toContain("You are in a personal scratchpad")
  })

  test("should hand no turn to an enclave whose key was revoked while its claim poll was open", async () => {
    expect(await claimFirstThreadReply({ revokeKey: true })).toBeNull()
  })
})
