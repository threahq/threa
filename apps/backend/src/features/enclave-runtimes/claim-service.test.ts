import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Pool } from "pg"
import { createModelRegistry, type SpendGate } from "@threahq/agent-runtime"
import * as db from "../../db"
import * as agents from "../agents"
import { AgentSessionRepository, ConversationSummaryRepository, PersonaRepository, hashCallbackToken } from "../agents"
import { StreamRepository, StreamEventRepository, StreamPoliciesRepository } from "../streams"
import * as streamsModule from "../streams"
import { OutboxRepository } from "../../lib/outbox"
import { E2eStreamActorsRepository, E2eStreamsRepository, StreamE2eKeyWrapsRepository } from "../e2e-streams"
import type { E2eStream, E2eStreamActor, StreamE2eKeyWrap } from "../e2e-streams"
import { MessageRepository } from "../messaging"
import { AttachmentRepository } from "../attachments"
import type { StorageProvider } from "../../lib/storage/s3-client"
import type { Message } from "../messaging"
import { UserRepository } from "../workspaces"
import type { UserPreferencesService } from "../user-preferences"
import {
  ENCLAVE_CLAIM_MAX_ATTEMPTS,
  ENCLAVE_CLAIM_TTL_SECONDS,
  ENCLAVE_PENDING_PARK_AFTER_MS,
  EnclaveInvocationsRepository,
  type EnclaveInvocation,
} from "./invocations-repository"
import { RewrapNotificationsRepository } from "../e2e-streams"
import {
  ENCLAVE_ASSIGNMENT_MAX_HISTORY_MESSAGES,
  ENCLAVE_ASSIGNMENT_MAX_INLINE_ATTACHMENTS,
  ENCLAVE_CLAIM_REQUEST_TIMEOUT_MS,
  AgentSessionStatuses,
} from "@threahq/types"
import {
  ENCLAVE_NO_PLACEABLE_MODEL_ERROR,
  EnclaveClaimService,
  enqueueEnclaveInvocation,
  MAX_INLINE_ATTACHMENT_COUNT,
  REWRAP_WEBPUSH_GRACE_MS,
  REWRAP_WEBPUSH_REEMIT_MS,
  STALE_RUNNING_HEARTBEAT_MS,
  type EnclaveModelPlacementDeps,
} from "./claim-service"
import { ENCLAVE_CLAIM_LONG_POLL_MAX_MS } from "./handlers"
import { ENCLAVE_INVOCATION_CHANNEL } from "./claim-nudge"

const pool = {} as Pool

const INVOCATION: EnclaveInvocation = {
  id: "einv_1",
  workspaceId: "ws_1",
  streamId: "stream_1",
  rootStreamId: "stream_1",
  messageId: "msg_trigger",
  triggeredBy: "usr_kris",
  status: "claimed",
  claimedByKeyId: "eik_live",
  claimToken: "cbtok_minted",
  claimExpiresAt: new Date(Date.now() + 60_000),
  sessionId: null,
  attempts: 1,
  errorMessage: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  completedAt: null,
}

const E2E: E2eStream = {
  streamId: "stream_1",
  workspaceId: "ws_1",
  enabledAt: new Date(),
  ownerUserId: "usr_owner",
  ownerUserKeyId: "e2ek_owner",
  currentKeyGeneration: 1,
  hasSealedName: false,
}
const ENCLAVE_ACTOR: E2eStreamActor = { kind: "enclave", actorId: "enclave", keyId: null }
const WRAP: StreamE2eKeyWrap = {
  keyGeneration: 1,
  recipientKeyId: "eik_live",
  recipientKind: "enclave",
  wrapEnc: "enc_1",
  wrapCt: "ct_1",
}
const TRIGGER = {
  id: "msg_trigger",
  authorType: "user",
  authorId: "usr_kris",
  createdAt: new Date("2026-06-02T09:27:00.000Z"),
  sequence: 2n,
  ciphertext: Buffer.from("cipher:hello"),
  envelope: { v: 2, keyGeneration: 1, iv: "aXY=", aad: "YWFk" },
} as unknown as Message

const ARIADNE = { ...agents.getBuiltInAgentConfig(agents.ARIADNE_AGENT_ID)!, ownerUserId: null } as never

afterEach(() => mock.restore())

const FAKE_STORAGE = { getObject: async () => Buffer.from("") } as unknown as StorageProvider
const FAKE_PREFERENCES = { getPreferences: async () => ({}) } as unknown as UserPreferencesService

function arrangeClaim(invocation: EnclaveInvocation = INVOCATION) {
  const findNextClaimable = spyOn(EnclaveInvocationsRepository, "findNextClaimable")
    .mockResolvedValueOnce(invocation)
    .mockResolvedValue(null)
  const claimNext = spyOn(EnclaveInvocationsRepository, "claimNext").mockResolvedValue(invocation)
  const completeClaimed = spyOn(EnclaveInvocationsRepository, "completeClaimed").mockResolvedValue(undefined)
  const failClaimed = spyOn(EnclaveInvocationsRepository, "failClaimed").mockResolvedValue(undefined)
  const attachSession = spyOn(EnclaveInvocationsRepository, "attachSession").mockResolvedValue(undefined)
  spyOn(EnclaveInvocationsRepository, "parkExhausted").mockResolvedValue([])
  spyOn(EnclaveInvocationsRepository, "findStalePending").mockResolvedValue([])
  spyOn(E2eStreamsRepository, "getByStreamId").mockResolvedValue(E2E)
  spyOn(E2eStreamActorsRepository, "listForStream").mockResolvedValue([ENCLAVE_ACTOR])
  spyOn(AgentSessionRepository, "findByTriggerMessage").mockResolvedValue(null)
  spyOn(MessageRepository, "findById").mockResolvedValue(TRIGGER)
  spyOn(StreamE2eKeyWrapsRepository, "listForStream").mockResolvedValue([WRAP])
  spyOn(MessageRepository, "findSurrounding").mockResolvedValue([])
  spyOn(AttachmentRepository, "findByMessageIds").mockResolvedValue(new Map())
  spyOn(AgentSessionRepository, "findRecentDigestStepsByStream").mockResolvedValue([])
  spyOn(AgentSessionRepository, "findSealedTranscriptsForReplay").mockResolvedValue([])
  spyOn(ConversationSummaryRepository, "findByStreamAndPersona").mockResolvedValue(null)
  spyOn(StreamRepository, "findById").mockResolvedValue({ id: "stream_1", workspaceId: "ws_1" } as never)
  spyOn(StreamPoliciesRepository, "getToolPolicy").mockResolvedValue(null)
  spyOn(streamsModule, "assertStreamWritable").mockResolvedValue({} as never)
  spyOn(UserRepository, "findByIds").mockResolvedValue([{ name: "Kris" }] as never)
  spyOn(PersonaRepository, "findById").mockResolvedValue(ARIADNE)
  spyOn(agents, "buildEnclaveSystemPrompt").mockResolvedValue({ stable: "You are Ariadne.", volatile: "" })

  const tx = { __tx: true } as never
  spyOn(db, "withTransaction").mockImplementation((async (_pool: unknown, fn: (client: never) => unknown) =>
    fn(tx)) as never)
  return { tx, findNextClaimable, claimNext, completeClaimed, failClaimed, attachSession }
}

const argsAfterDb = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((c) => c.slice(1))

const ALLOW_ALL: SpendGate = { admit: async () => ({ allowed: true }) }

const UNPINNED_PLACEMENT: EnclaveModelPlacementDeps = {
  modelRegistry: createModelRegistry(),
  aiResidency: { isPinned: async () => false },
  loadModelEntitlements: async () => ({ premiumModels: false, lockedModels: false }),
}

function service() {
  return new EnclaveClaimService({
    pool,
    storage: FAKE_STORAGE,
    userPreferencesService: FAKE_PREFERENCES,
    spendGate: ALLOW_ALL,
    modelPlacement: UNPINNED_PLACEMENT,
  })
}

describe("EnclaveClaimService.claimTurn", () => {
  it("commits the session row, the started lifecycle event, and the claim's session stamp in one transaction (INV-7)", async () => {
    const { tx, attachSession: attach } = arrangeClaim()
    const insertSession = spyOn(AgentSessionRepository, "insertRunningOrSkip").mockResolvedValue({
      id: "session_1",
      createdAt: new Date("2026-06-02T09:27:01.000Z"),
    } as never)
    const insertEvent = spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    const insertOutbox = spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)

    const assignment = await service().claimTurn("eik_live")

    expect(assignment).not.toBeNull()
    expect(insertSession.mock.calls[0]![0]).toBe(tx)
    expect(insertEvent.mock.calls[0]![0]).toBe(tx)
    expect(attach.mock.calls[0]![0]).toBe(tx)
    expect(argsAfterDb(attach)).toEqual([[{ workspaceId: "ws_1", id: "einv_1", sessionId: expect.any(String) }]])
    expect(insertEvent.mock.calls[0]![1]).toMatchObject({
      streamId: "stream_1",
      eventType: "agent_session:started",
      payload: { personaId: agents.ARIADNE_AGENT_ID, triggerMessageId: "msg_trigger" },
    })
    expect(insertOutbox.mock.calls[0]![0]).toBe(tx)
    expect(insertOutbox.mock.calls[0]![1]).toBe("agent_session:started")
  })

  it("binds callbacks to the claiming runner: the claim token rides the assignment, its hash the row, plus the seal generation (Phase 2.4b)", async () => {
    arrangeClaim()
    const insertSession = spyOn(AgentSessionRepository, "insertRunningOrSkip").mockResolvedValue({
      id: "session_1",
      createdAt: new Date("2026-06-02T09:27:01.000Z"),
    } as never)
    spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)

    const assignment = await service().claimTurn("eik_live")

    const inserted = insertSession.mock.calls[0]![1] as {
      serverId: string
      callbackTokenHash: string
      replyKeyGeneration: number
    }
    expect(typeof assignment!.callbackToken).toBe("string")
    expect(assignment!.callbackToken!.length).toBeGreaterThan(0)
    expect(inserted.callbackTokenHash).toBe(hashCallbackToken(assignment!.callbackToken!))
    expect(inserted.serverId).toBe("eik_live")
    expect(inserted.replyKeyGeneration).toBe(assignment!.reply.keyGeneration)
  })

  it("resolves the SSK + wraps from the invocation's root for a thread trigger (reply still lands in the thread)", async () => {
    arrangeClaim({ ...INVOCATION, rootStreamId: "stream_root" })
    spyOn(StreamRepository, "findById").mockImplementation((async (_p: unknown, _workspaceId: string, id: string) =>
      id === "stream_1"
        ? { id: "stream_1", workspaceId: "ws_1", type: "thread", rootStreamId: "stream_root" }
        : { id: "stream_root", workspaceId: "ws_1", rootStreamId: null }) as never)
    const getE2e = spyOn(E2eStreamsRepository, "getByStreamId").mockResolvedValue({ ...E2E, streamId: "stream_root" })
    const listWraps = spyOn(StreamE2eKeyWrapsRepository, "listForStream").mockResolvedValue([WRAP])
    const getPolicy = spyOn(StreamPoliciesRepository, "getToolPolicy").mockResolvedValue(null)
    const insertSession = spyOn(AgentSessionRepository, "insertRunningOrSkip").mockResolvedValue({
      id: "session_1",
      createdAt: new Date(),
    } as never)
    spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)

    const assignment = await service().claimTurn("eik_live")

    expect(getE2e).toHaveBeenCalledWith(pool, "ws_1", "stream_root")
    expect(listWraps).toHaveBeenCalledWith(pool, "ws_1", "stream_root")
    expect(getPolicy).toHaveBeenCalledWith(
      pool,
      "ws_1",
      expect.objectContaining({ id: "stream_1", rootStreamId: "stream_root" })
    )
    expect(assignment!.streamId).toBe("stream_root")
    expect(insertSession.mock.calls[0]![1]).toMatchObject({ streamId: "stream_1" })
  })

  it("should use the workspace's persona override when one exists", async () => {
    arrangeClaim()
    const findPersona = spyOn(PersonaRepository, "findById").mockResolvedValue({
      ...agents.getBuiltInAgentConfig(agents.ARIADNE_AGENT_ID)!,
      model: "openai/gpt-6-luna",
      tonePrompt: "Answer like a lighthouse keeper.",
    } as never)
    const buildPrompt = spyOn(agents, "buildEnclaveSystemPrompt").mockResolvedValue({ stable: "S", volatile: "" })
    spyOn(AgentSessionRepository, "insertRunningOrSkip").mockResolvedValue({
      id: "session_1",
      createdAt: new Date(),
    } as never)
    spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)

    const assignment = await service().claimTurn("eik_live")

    expect(findPersona).toHaveBeenCalledWith(pool, "ws_1", agents.ARIADNE_AGENT_ID)
    expect(assignment!.model).toBe("openai/gpt-6-luna")
    expect(buildPrompt.mock.calls[0]![0].persona).toMatchObject({
      id: agents.ARIADNE_AGENT_ID,
      model: "openai/gpt-6-luna",
      tonePrompt: "Answer like a lighthouse keeper.",
    })
  })

  describe("model placement", () => {
    const SONNET = "anthropic/claude-sonnet-4.6"
    const claimWith = async (model: string, modelPlacement: EnclaveModelPlacementDeps) => {
      arrangeClaim()
      spyOn(PersonaRepository, "findById").mockResolvedValue({ ...(ARIADNE as object), model } as never)
      spyOn(AgentSessionRepository, "insertRunningOrSkip").mockResolvedValue({
        id: "session_1",
        createdAt: new Date(),
      } as never)
      spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
      spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)
      const assignment = await new EnclaveClaimService({
        pool,
        storage: FAKE_STORAGE,
        userPreferencesService: FAKE_PREFERENCES,
        spendGate: ALLOW_ALL,
        modelPlacement,
      }).claimTurn("eik_live")
      return { model: assignment!.model, fallbackModels: assignment!.fallbackModels }
    }

    it("should send the fallback models in order when the assignment is built", async () => {
      expect(await claimWith(SONNET, UNPINNED_PLACEMENT)).toEqual({
        model: SONNET,
        fallbackModels: ["anthropic/claude-haiku-5.5", "openai/gpt-6-luna"],
      })
    })

    it("should never place a single-region model when the workspace is residency-pinned", async () => {
      const registry = createModelRegistry()
      const placement = (pinned: boolean): EnclaveModelPlacementDeps => ({
        ...UNPINNED_PLACEMENT,
        modelRegistry: { ...registry, isSingleRegion: (model) => model === SONNET },
        aiResidency: { isPinned: async () => pinned },
      })
      expect({
        pinned: await claimWith(SONNET, placement(true)),
        unpinned: await claimWith(SONNET, placement(false)),
      }).toEqual({
        pinned: { model: "anthropic/claude-haiku-5.5", fallbackModels: ["openai/gpt-6-luna"] },
        unpinned: { model: SONNET, fallbackModels: ["anthropic/claude-haiku-5.5", "openai/gpt-6-luna"] },
      })
    })

    it("should switch to a model OpenRouter serves when the persona's model has no OpenRouter route", async () => {
      expect(await claimWith("subq/subq-savant-1.5", UNPINNED_PLACEMENT)).toEqual({
        model: "anthropic/claude-haiku-5.5",
        fallbackModels: ["openai/gpt-6-luna"],
      })
    })

    it("should hold back a premium model until the workspace opts in", async () => {
      const PREMIUM = "anthropic/claude-opus-5.6"
      expect({
        off: await claimWith(PREMIUM, UNPINNED_PLACEMENT),
        on: await claimWith(PREMIUM, {
          ...UNPINNED_PLACEMENT,
          loadModelEntitlements: async () => ({ premiumModels: true, lockedModels: false }),
        }),
      }).toEqual({
        off: { model: "anthropic/claude-haiku-5.5", fallbackModels: ["openai/gpt-6-luna"] },
        on: { model: PREMIUM, fallbackModels: ["anthropic/claude-haiku-5.5", "openai/gpt-6-luna"] },
      })
    })
  })

  it("should build the prompt from the thread, not its root, when the trigger is a thread reply", async () => {
    arrangeClaim({ ...INVOCATION, rootStreamId: "stream_root" })
    spyOn(StreamRepository, "findById").mockImplementation((async (_p: unknown, _workspaceId: string, id: string) =>
      id === "stream_1"
        ? { id: "stream_1", workspaceId: "ws_1", type: "thread", rootStreamId: "stream_root" }
        : { id: "stream_root", workspaceId: "ws_1", rootStreamId: null }) as never)
    spyOn(E2eStreamsRepository, "getByStreamId").mockResolvedValue({ ...E2E, streamId: "stream_root" })
    const buildPrompt = spyOn(agents, "buildEnclaveSystemPrompt").mockResolvedValue({ stable: "S", volatile: "" })
    spyOn(AgentSessionRepository, "insertRunningOrSkip").mockResolvedValue({
      id: "session_1",
      createdAt: new Date(),
    } as never)
    spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)

    await service().claimTurn("eik_live")

    expect(buildPrompt.mock.calls[0]![0]).toMatchObject({
      stream: { id: "stream_1", type: "thread" },
      invokingUserId: "usr_kris",
      toolPolicy: null,
    })
  })

  it("ships attachment ciphertext for the trigger AND recent history, trigger first", async () => {
    arrangeClaim()
    spyOn(MessageRepository, "findSurrounding").mockResolvedValue([
      {
        id: "msg_history",
        authorId: "usr_kris",
        authorType: "user",
        createdAt: new Date("2026-06-02T09:20:00.000Z"),
        sequence: 1n,
        ciphertext: Buffer.from("cipher:earlier"),
        envelope: { v: 2, keyGeneration: 1, iv: "aXY=", aad: "YWFk" },
      },
      TRIGGER,
    ] as never)
    spyOn(AttachmentRepository, "findByMessageIds").mockResolvedValue(
      new Map([
        ["msg_trigger", [{ id: "attach_t", e2eOnly: true, sizeBytes: 10, storagePath: "p/t" }]],
        ["msg_history", [{ id: "attach_h", e2eOnly: true, sizeBytes: 10, storagePath: "p/h" }]],
      ]) as never
    )
    const getObject = mock(async (path: string) => Buffer.from(`bytes:${path}`))
    spyOn(AgentSessionRepository, "insertRunningOrSkip").mockResolvedValue({
      id: "session_1",
      createdAt: new Date(),
    } as never)
    spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)

    const svc = new EnclaveClaimService({
      pool,
      storage: { getObject } as unknown as StorageProvider,
      userPreferencesService: FAKE_PREFERENCES,
      spendGate: ALLOW_ALL,
      modelPlacement: UNPINNED_PLACEMENT,
    })
    const assignment = await svc.claimTurn("eik_live")

    expect(assignment!.attachmentCiphertexts).toEqual([
      { attachmentId: "attach_t", ciphertext: Buffer.from("bytes:p/t").toString("base64") },
      { attachmentId: "attach_h", ciphertext: Buffer.from("bytes:p/h").toString("base64") },
    ])
  })

  it("fails loudly — leaving the row claimed for the TTL to recycle — when the wraps no longer cover the claiming key", async () => {
    const { completeClaimed } = arrangeClaim()
    spyOn(StreamE2eKeyWrapsRepository, "listForStream").mockResolvedValue([{ ...WRAP, recipientKeyId: "eik_dead" }])
    const insertSession = spyOn(AgentSessionRepository, "insertRunningOrSkip")

    await expect(service().claimTurn("eik_live")).rejects.toThrow(/no longer covers/)
    expect(insertSession).not.toHaveBeenCalled()
    expect(completeClaimed).not.toHaveBeenCalled()
  })

  it("completes the claim as a no-op and keeps claiming when the one-running guard skips the session", async () => {
    const { completeClaimed, findNextClaimable } = arrangeClaim()
    spyOn(AgentSessionRepository, "insertRunningOrSkip").mockResolvedValue(null)
    const insertEvent = spyOn(StreamEventRepository, "insert")

    expect(await service().claimTurn("eik_live")).toBeNull()

    expect(insertEvent).not.toHaveBeenCalled()
    expect(completeClaimed).toHaveBeenCalledWith(pool, "ws_1", "einv_1")
    expect(findNextClaimable).toHaveBeenCalledTimes(2)
  })

  it("defers — leaving the claim to its TTL — when the trigger's RUNNING session looks runnerless (stale heartbeat)", async () => {
    const { completeClaimed, findNextClaimable } = arrangeClaim()
    spyOn(AgentSessionRepository, "findByTriggerMessage").mockResolvedValue({
      id: "session_prior",
      status: AgentSessionStatuses.RUNNING,
      heartbeatAt: new Date(Date.now() - 120_000),
    } as never)
    const insertSession = spyOn(AgentSessionRepository, "insertRunningOrSkip")

    expect(await service().claimTurn("eik_live")).toBeNull()
    expect(insertSession).not.toHaveBeenCalled()
    expect(completeClaimed).not.toHaveBeenCalled()
    expect(findNextClaimable).toHaveBeenCalledTimes(1)
  })

  it("should still claim a turn when the unservable-owner nudge sweep throws", async () => {
    arrangeClaim()
    spyOn(EnclaveInvocationsRepository, "findUnservablePending").mockRejectedValue(new Error("nudge query failed"))
    spyOn(AgentSessionRepository, "insertRunningOrSkip").mockResolvedValue({
      id: "session_1",
      createdAt: new Date("2026-06-02T09:27:01.000Z"),
    } as never)
    spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)

    expect(await service().claimTurn("eik_live")).not.toBeNull()
  })

  it("re-assigns a fresh session when the trigger's prior session FAILED", async () => {
    arrangeClaim()
    spyOn(AgentSessionRepository, "findByTriggerMessage").mockResolvedValue({
      id: "session_prior",
      status: AgentSessionStatuses.FAILED,
    } as never)
    const insertSession = spyOn(AgentSessionRepository, "insertRunningOrSkip").mockResolvedValue({
      id: "session_2",
      createdAt: new Date(),
    } as never)
    spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)

    const assignment = await service().claimTurn("eik_live")
    expect(assignment).not.toBeNull()
    expect(insertSession).toHaveBeenCalledTimes(1)
  })
})

describe("EnclaveClaimService invocation writes carry the claimed row's workspace", () => {
  const CLAIM_PARAMS = {
    invocationId: "einv_1",
    keyId: "eik_live",
    claimToken: expect.any(String),
    claimTtlSeconds: ENCLAVE_CLAIM_TTL_SECONDS,
    maxAttempts: ENCLAVE_CLAIM_MAX_ATTEMPTS,
  }
  const failedClaim = (errorMessage: string) => [
    [{ workspaceId: "ws_1", id: "einv_1", keyId: "eik_live", claimToken: expect.any(String), errorMessage }],
  ]

  function stubSessionInsert(id: string) {
    spyOn(AgentSessionRepository, "insertRunningOrSkip").mockResolvedValue({ id, createdAt: new Date() } as never)
    spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)
  }

  it("claims the polled candidate by id inside its own workspace", async () => {
    const { claimNext } = arrangeClaim()
    stubSessionInsert("session_1")

    await service().claimTurn("eik_live")

    expect(argsAfterDb(claimNext)).toEqual([["ws_1", CLAIM_PARAMS]])
  })

  it("stamps the denied session and fails the claim in its workspace when AI spend is denied", async () => {
    const { attachSession, failClaimed } = arrangeClaim()
    stubSessionInsert("session_denied")
    const failSession = spyOn(agents, "failSessionWithLifecycleInTransaction").mockImplementation((async (
      tx: never,
      _session: unknown,
      _stream: unknown,
      _error: string,
      onFailed?: (tx: never) => Promise<void>
    ) => {
      await onFailed?.(tx)
      return true
    }) as never)
    const denying = new EnclaveClaimService({
      pool,
      storage: FAKE_STORAGE,
      userPreferencesService: FAKE_PREFERENCES,
      spendGate: { admit: async () => ({ allowed: false, reason: "user_disabled" }) },
      modelPlacement: UNPINNED_PLACEMENT,
    })

    expect(await denying.claimTurn("eik_live")).toBeNull()

    const deniedSessionId = (failSession.mock.calls[0]![1] as { id: string }).id
    expect(argsAfterDb(attachSession)).toEqual([[{ workspaceId: "ws_1", id: "einv_1", sessionId: deniedSessionId }]])
    expect(argsAfterDb(failClaimed)).toEqual(failedClaim("AI_SPEND_DENIED:user_disabled"))
  })

  it("should fail the turn visibly when residency pinning blocks every model in the chain", async () => {
    const { attachSession, failClaimed } = arrangeClaim()
    stubSessionInsert("session_unplaceable")
    const failSession = spyOn(agents, "failSessionWithLifecycleInTransaction").mockImplementation((async (
      tx: never,
      _session: unknown,
      _stream: unknown,
      _error: string,
      onFailed?: (tx: never) => Promise<void>
    ) => {
      await onFailed?.(tx)
      return true
    }) as never)
    const registry = createModelRegistry()
    const unplaceable = new EnclaveClaimService({
      pool,
      storage: FAKE_STORAGE,
      userPreferencesService: FAKE_PREFERENCES,
      spendGate: ALLOW_ALL,
      modelPlacement: {
        ...UNPINNED_PLACEMENT,
        modelRegistry: { ...registry, isSingleRegion: () => true },
        aiResidency: { isPinned: async () => true },
      },
    })

    expect(await unplaceable.claimTurn("eik_live")).toBeNull()

    const failedSessionId = (failSession.mock.calls[0]![1] as { id: string }).id
    expect(failSession.mock.calls[0]![3]).toBe(ENCLAVE_NO_PLACEABLE_MODEL_ERROR)
    expect(argsAfterDb(attachSession)).toEqual([[{ workspaceId: "ws_1", id: "einv_1", sessionId: failedSessionId }]])
    expect(argsAfterDb(failClaimed)).toEqual(failedClaim("NO_PLACEABLE_MODEL"))
  })
})

describe("enqueueEnclaveInvocation wake-up nudge", () => {
  const enqueueParams = {
    workspaceId: "ws_1",
    streamId: "stream_1",
    rootStreamId: "stream_1",
    messageId: "msg_trigger",
    triggeredBy: "usr_kris",
  }

  it("rings the doorbell after a fresh insert so a parked long-poll reacts now", async () => {
    spyOn(EnclaveInvocationsRepository, "insertPending").mockResolvedValue(true)
    const query = mock(async (_sql: string) => ({}) as never)
    const db = { query } as unknown as Pool

    await enqueueEnclaveInvocation(db, enqueueParams)

    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0]?.[0]).toContain(`NOTIFY ${ENCLAVE_INVOCATION_CHANNEL}`)
  })

  it("stays silent when the trigger was a redelivery (no new row, no needless wake)", async () => {
    spyOn(EnclaveInvocationsRepository, "insertPending").mockResolvedValue(false)
    const query = mock(async (_sql: string) => ({}) as never)
    const db = { query } as unknown as Pool

    await enqueueEnclaveInvocation(db, enqueueParams)

    expect(query).not.toHaveBeenCalled()
  })
})

describe("EnclaveClaimService re-wrap nudge sweep", () => {
  function arrangeNudge(createdAt: Date) {
    spyOn(EnclaveInvocationsRepository, "parkExhausted").mockResolvedValue([])
    spyOn(EnclaveInvocationsRepository, "findStalePending").mockResolvedValue([])
    spyOn(EnclaveInvocationsRepository, "findNextClaimable").mockResolvedValue(null)
    spyOn(EnclaveInvocationsRepository, "findUnservablePending").mockResolvedValue([
      { id: "einv_stuck", workspaceId: "ws_1", rootStreamId: "stream_root", ownerUserId: "usr_owner", createdAt },
    ])
    const tx = { __tx: true } as never
    spyOn(db, "withTransaction").mockImplementation((async (_pool: unknown, fn: (client: never) => unknown) =>
      fn(tx)) as never)
    const insertOutbox = spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)
    return { insertOutbox }
  }

  it("nudges the owner of a stuck stream over the socket immediately, holding web-push for the grace window", async () => {
    spyOn(RewrapNotificationsRepository, "claimSocketNudge").mockResolvedValue(true)
    const webpush = spyOn(RewrapNotificationsRepository, "claimWebpushNudge").mockResolvedValue(true)
    const { insertOutbox } = arrangeNudge(new Date())

    await service().claimTurn("eik_fresh")

    const types = insertOutbox.mock.calls.map((c) => c[1])
    expect(types).toContain("e2e:rewrap_needed")
    expect(webpush).not.toHaveBeenCalled()
    expect(types).not.toContain("e2e:rewrap_nudge")
    const socketCall = insertOutbox.mock.calls.find((c) => c[1] === "e2e:rewrap_needed")!
    expect(socketCall[2]).toEqual({ workspaceId: "ws_1", targetUserId: "usr_owner", rootStreamId: "stream_root" })
  })

  it("escalates to a web-push once the stuck turn has outlived the grace window", async () => {
    spyOn(RewrapNotificationsRepository, "claimSocketNudge").mockResolvedValue(true)
    spyOn(RewrapNotificationsRepository, "claimWebpushNudge").mockResolvedValue(true)
    const { insertOutbox } = arrangeNudge(new Date(Date.now() - 5 * 60 * 1000))

    await service().claimTurn("eik_fresh")

    const types = insertOutbox.mock.calls.map((c) => c[1])
    expect(types).toContain("e2e:rewrap_needed")
    expect(types).toContain("e2e:rewrap_nudge")
  })
})

describe("EnclaveClaimService contract with the enclave and its own timers", () => {
  it("should keep claim caps within the enclave assignment limits when either side changes", () => {
    expect({
      inlineAttachments: MAX_INLINE_ATTACHMENT_COUNT <= ENCLAVE_ASSIGNMENT_MAX_INLINE_ATTACHMENTS,
      historyMessages: agents.CONTEXT_WINDOW_CANDIDATE_CEILING <= ENCLAVE_ASSIGNMENT_MAX_HISTORY_MESSAGES,
      longPollAnswersBeforeEnclaveTimeout: ENCLAVE_CLAIM_LONG_POLL_MAX_MS < ENCLAVE_CLAIM_REQUEST_TIMEOUT_MS,
    }).toEqual({ inlineAttachments: true, historyMessages: true, longPollAnswersBeforeEnclaveTimeout: true })
  })

  it("should keep the enclave timers ordered when one window changes", () => {
    expect({
      staleHeartbeatMatchesOrphanCleanup:
        STALE_RUNNING_HEARTBEAT_MS === agents.ORPHAN_SESSION_STALE_THRESHOLD_SECONDS * 1000,
      graceBeforeReemit: REWRAP_WEBPUSH_GRACE_MS < REWRAP_WEBPUSH_REEMIT_MS,
      reemitBeforePark: REWRAP_WEBPUSH_REEMIT_MS < ENCLAVE_PENDING_PARK_AFTER_MS,
    }).toEqual({ staleHeartbeatMatchesOrphanCleanup: true, graceBeforeReemit: true, reemitBeforePark: true })
  })
})
