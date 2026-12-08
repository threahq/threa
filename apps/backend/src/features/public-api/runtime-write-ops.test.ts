import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Pool, PoolClient } from "pg"
import * as agentRuntime from "@threahq/agent-runtime"
import { createBotRuntimeWriteOps } from "./runtime-write-ops"
import * as e2eStreams from "../e2e-streams"
import { E2eStreamsRepository, StreamE2eKeyWrapsRepository } from "../e2e-streams"
import { RuntimeE2eKeysRepository, type BotInvocation, type BotRuntimeService } from "../bot-runtimes"
import { MessageRepository } from "../messaging"
import { AgentSessionRepository } from "../agents"

function invocation(
  overrides: Partial<Extract<BotInvocation, { sourceMessageId: string }>> = {}
): Extract<BotInvocation, { sourceMessageId: string }> {
  return {
    id: "binv_1",
    workspaceId: "ws_1",
    rootStreamId: "stream_root",
    activeStreamId: "stream_active",
    sourceMessageId: "msg_1",
    responseStreamId: "stream_active",
    actorType: "bot",
    actorId: "bot_1",
    trigger: "active-scratchpad",
    requiredCapability: "active-scratchpad",
    promptMarkdown: "revision two",
    sourceMessageRevision: 2,
    claimedSourceMessageRevision: 1,
    claimedInputUpdateMode: "live",
    cancellationReason: null,
    authorUserId: "usr_1",
    mentionedActorSlugs: [],
    status: "claimed",
    targetInstanceId: null,
    targetRuntimeSessionId: null,
    claimedByInstanceId: "inst_1",
    claimedRuntimeSessionId: null,
    claimedRuntimeSessionClaimToken: null,
    claimToken: "tok_1",
    claimExpiresAt: new Date("2030-01-01T00:00:00.000Z"),
    attempts: 1,
    errorMessage: null,
    metadata: {},
    createdAt: new Date(),
    updatedAt: new Date(),
    completedAt: null,
    ...overrides,
  }
}

function setup(serviceOverrides: Partial<BotRuntimeService> = {}) {
  const queries: string[] = []
  const client = {
    query: mock(async (query: string) => {
      queries.push(query)
      return { rows: [] }
    }),
    release: mock(() => {}),
  } as unknown as PoolClient
  const connect = mock(async () => client)
  const pool = { connect } as unknown as Pool
  const service = {
    renewInvocationClaimInTransaction: mock(async () => invocation()),
    cancelOwnedClaimForKeyGrantLossInTransaction: mock(async () =>
      invocation({ status: "cancelled", cancellationReason: "key_grant_lost" })
    ),
    upsertPresenceFromBotKey: mock(async () => ({
      ...invocation(),
      botId: "bot_1",
      runtimeKind: "openclaw",
      instanceId: "inst_1",
      displayName: null,
      status: "available",
      acceptingInvocations: true,
      capabilities: {},
      manifest: { output: {}, input: { updates: "live" } },
      statusText: null,
      publicKey: null,
      publicKeyId: null,
      lastSeenAt: new Date(),
    })),
    ...serviceOverrides,
  } as unknown as BotRuntimeService
  spyOn(AgentSessionRepository, "updateHeartbeat").mockResolvedValue(undefined as never)
  spyOn(AgentSessionRepository, "updateInvocationReplyKeyGeneration").mockResolvedValue(true)
  return {
    client,
    connect,
    pool,
    queries,
    service,
    ops: createBotRuntimeWriteOps({
      pool,
      io: {} as never,
      botRuntimeService: service,
      botChannelService: {} as never,
    }),
  }
}

const params = {
  workspaceId: "ws_1",
  botId: "bot_1",
  invocationId: "binv_1",
  instanceId: "inst_1",
  claimToken: "tok_1",
  claimTtlSeconds: 60,
  knownSourceRevision: 1,
}

describe("runtime renew control snapshot", () => {
  afterEach(() => mock.restore())

  it("retries serialization failures with a rolled-back fresh transaction only", async () => {
    const serializationFailure = Object.assign(new Error("serialization failure"), { code: "40001" })
    const arbitraryFailure = Object.assign(new Error("arbitrary failure"), { code: "XX000" })
    const renew = mock(async () => {
      if (renew.mock.calls.length === 1) throw serializationFailure
      return invocation()
    })
    const { ops, connect, queries } = setup({ renewInvocationClaimInTransaction: renew })
    spyOn(e2eStreams, "resolveSealingContext").mockResolvedValue({
      streamIsE2e: false,
      actorHasGrant: false,
      externalSealedDelivery: false,
    })
    spyOn(agentRuntime, "resolveDeliveryVerdict").mockReturnValue({ delivery: "plaintext" })

    await expect(ops.renewClaim(params)).resolves.toMatchObject({ status: "active" })
    expect({
      connections: connect.mock.calls.length,
      rollbacks: queries.filter((query) => query === "ROLLBACK"),
    }).toEqual({
      connections: 2,
      rollbacks: ["ROLLBACK"],
    })

    renew.mockImplementation(async () => {
      throw arbitraryFailure
    })
    const connectionsBefore = connect.mock.calls.length
    await expect(ops.renewClaim(params)).rejects.toBe(arbitraryFailure)
    expect(connect.mock.calls.length - connectionsBefore).toBe(1)
  })

  it("fails closed when sealed delivery is denied", async () => {
    spyOn(e2eStreams, "resolveSealingContext").mockResolvedValue({
      streamIsE2e: true,
      actorHasGrant: false,
      externalSealedDelivery: true,
    })
    spyOn(agentRuntime, "resolveDeliveryVerdict").mockReturnValue({ delivery: "denied", reason: "no-key-grant" })
    const { client, service, ops } = setup()

    const result = await ops.renewClaim({ ...params, knownSourceRevision: 2 })

    expect(result).toEqual({
      invocationId: "binv_1",
      status: "cancelled",
      claimExpiresAt: null,
      sourceRevision: 2,
      reason: "key_grant_lost",
    })
    expect(service.cancelOwnedClaimForKeyGrantLossInTransaction).toHaveBeenCalledWith(client, expect.any(Object))
    expect(result).not.toHaveProperty("update")
  })

  it("returns a retry conflict instead of labelling a newer trigger as the locked revision", async () => {
    spyOn(e2eStreams, "resolveSealingContext").mockResolvedValue({
      streamIsE2e: true,
      actorHasGrant: true,
      externalSealedDelivery: true,
    })
    spyOn(agentRuntime, "resolveDeliveryVerdict").mockReturnValue({ delivery: "sealed" })
    spyOn(RuntimeE2eKeysRepository, "listEligibleKeyIdsForInstance").mockResolvedValue(["bik_1"])
    spyOn(E2eStreamsRepository, "getByStreamId").mockResolvedValue({ currentKeyGeneration: 2 } as never)
    spyOn(StreamE2eKeyWrapsRepository, "listForStream").mockResolvedValue([])
    spyOn(MessageRepository, "findInvocationSourceStateForShare").mockResolvedValue({
      workspaceId: "ws_1",
      streamId: "stream_active",
      revision: 3,
      deleted: false,
      ciphertext: Buffer.from("newer"),
      envelope: { v: 2, keyGeneration: 2, iv: "aXY=", aad: "YWFk" },
    } as never)
    const { ops, service } = setup()

    await expect(ops.renewClaim(params)).rejects.toMatchObject({ status: 409, code: "INVOCATION_CONTROL_RETRY" })
    expect(service.cancelOwnedClaimForKeyGrantLossInTransaction).not.toHaveBeenCalled()
  })
})
