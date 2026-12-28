import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import type { Server } from "socket.io"
import { buildTranscriptAad, bytesToBase64 } from "@threahq/crypto"
import {
  AuthorTypes,
  ENCLAVE_CALLBACK_TOKEN_HEADER,
  ENCLAVE_TRANSCRIPT_REPLAY_BUDGET_BYTES,
  AgentSessionStatuses,
} from "@threahq/types"
import * as db from "../../db"
import { HttpError } from "../../lib/errors"
import {
  AgentSessionRepository,
  ARIADNE_AGENT_ID,
  ConversationSummaryRepository,
  PersonaRepository,
  hashCallbackToken,
} from "../agents"
import { UserRepository } from "../workspaces"
import { StreamRepository, StreamEventRepository } from "../streams"
import * as streamsModule from "../streams"
import { E2eStreamsRepository } from "../e2e-streams"
import { OutboxRepository } from "../../lib/outbox"
import { MessageRepository, type EventService } from "../messaging"
import { DynamicNamingStateRepository } from "../dynamic-naming"
import { createModelRegistry } from "@threahq/agent-runtime"
import type { AICostServiceLike } from "../ai-usage"
import { createEnclaveSessionHandlers } from "./session-handlers"
import { ENCLAVE_CLAIM_TTL_SECONDS, EnclaveInvocationsRepository } from "./invocations-repository"

const poolClient = {
  query: mock(async () => ({ rows: [], rowCount: 0 })),
  release: mock(() => {}),
}
const pool = {
  query: poolClient.query,
  connect: mock(async () => poolClient),
} as unknown as Pool

function fakeRes(): Response & { statusCode: number; jsonBody?: unknown } {
  const res = {
    statusCode: 0,
    jsonBody: undefined as unknown,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(body: unknown) {
      this.jsonBody = body
      return this
    },
    end() {
      return this
    },
  }
  return res as unknown as Response & { statusCode: number; jsonBody?: unknown }
}

const CB_TOKEN = "cbtok_good"

function req(
  id: string | undefined,
  body: unknown,
  headers: Record<string, string> = { [ENCLAVE_CALLBACK_TOKEN_HEADER]: CB_TOKEN }
): Request {
  return {
    params: { id },
    body,
    header: (name: string) => headers[name],
  } as unknown as Request
}

const SESSION = {
  id: "session_1",
  workspaceId: "ws_1",
  streamId: "stream_1",
  personaId: "persona_ariadne",
  status: AgentSessionStatuses.RUNNING,
  lastSeenSequence: null,
  triggerMessageId: "msg_trigger",
  callbackTokenHash: hashCallbackToken(CB_TOKEN),
  createdAt: new Date("2026-05-30T00:00:00.000Z"),
} as unknown as Awaited<ReturnType<typeof AgentSessionRepository.findByIdForCallback>>

const MESSAGE_BODY = {
  messageId: "msg_a",
  ciphertext: "Y3Q=",
  envelope: { v: 2, keyGeneration: 0, iv: "aXY=", aad: "YWFk" },
}
const COMPLETE_BODY = { messageIds: ["msg_a", "msg_b"], model: "anthropic/claude-sonnet-4.6" }
const COMPLETE_BODY_WITH_USAGE = {
  ...COMPLETE_BODY,
  usage: { promptTokens: 1200, completionTokens: 340, cost: 0.0123 },
}

const STEP_BODY = {
  stepId: "step_a",
  stepType: "thinking",
  ciphertext: "Y3Q=",
  envelope: { v: 2, keyGeneration: 0, iv: "aXY=", aad: "YWFk" },
  durationMs: 1500,
}

const STEP_START_BODY = {
  stepId: "step_b",
  stepType: "web_search",
}

afterEach(() => mock.restore())

function fakeIo() {
  const emit = mock((_event: string, _payload: unknown) => {})
  const io = { to: mock((_room: string) => ({ emit })) } as unknown as Server
  return { io, emit }
}

function fakeCostService() {
  const recordUsage = mock(async (_params: Record<string, unknown>) => {})
  return { costService: { recordUsage } as unknown as AICostServiceLike, recordUsage }
}

function makeHandlers(createMessage = mock(async (_input: Record<string, unknown>) => ({}) as never)) {
  const releaseClaim = spyOn(DynamicNamingStateRepository, "releaseOwnedClaim").mockResolvedValue(0)
  spyOn(streamsModule, "assertStreamWritable").mockResolvedValue({} as never)
  if (!("mock" in MessageRepository.findById)) {
    spyOn(MessageRepository, "findById").mockResolvedValue({
      id: "msg_trigger",
      authorId: "usr_1",
      authorType: AuthorTypes.USER,
    } as never)
  }
  const createMessageForPrincipalInTransaction = mock(async (_tx, _principal, input) => ({
    message: await createMessage(input),
    created: true,
  }))
  const eventService = {
    createMessage,
    createMessageForPrincipalInTransaction,
  } as unknown as EventService
  const { io, emit } = fakeIo()
  const { costService, recordUsage } = fakeCostService()
  const renewClaim = spyOn(EnclaveInvocationsRepository, "renewBySession").mockResolvedValue(undefined)
  const completeClaim = spyOn(EnclaveInvocationsRepository, "completeBySession").mockResolvedValue(undefined)
  const failClaim = spyOn(EnclaveInvocationsRepository, "failBySession").mockResolvedValue(undefined)
  const enqueueCatchUp = spyOn(EnclaveInvocationsRepository, "insertOrReopen").mockResolvedValue(true)
  return {
    handlers: createEnclaveSessionHandlers({
      pool,
      eventService,
      io,
      costService,
      modelRegistry: createModelRegistry(),
    }),
    createMessage,
    createMessageForPrincipalInTransaction,
    io,
    emit,
    recordUsage,
    renewClaim,
    completeClaim,
    failClaim,
    enqueueCatchUp,
    releaseClaim,
  }
}

describe("createEnclaveSessionHandlers.message", () => {
  it("terminalizes a generated-write denial once without writing output", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({
      id: "stream_1",
      workspaceId: "ws_1",
      rootStreamId: null,
    } as never)
    const updateStatus = spyOn(AgentSessionRepository, "updateStatus")
      .mockResolvedValueOnce({ ...SESSION, status: AgentSessionStatuses.FAILED } as never)
      .mockResolvedValueOnce(null)
    spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([])
    const lifecycle = spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_failed" } as never)
    spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)
    const { handlers, createMessage, createMessageForPrincipalInTransaction, failClaim, releaseClaim } = makeHandlers()
    createMessageForPrincipalInTransaction.mockRejectedValue(
      new HttpError("read only", { status: 403, code: "STREAM_READ_ONLY", details: { reason: "archived" } })
    )

    await expect(handlers.message(req("session_1", MESSAGE_BODY), fakeRes())).rejects.toMatchObject({
      code: "STREAM_READ_ONLY",
    })
    await expect(handlers.message(req("session_1", MESSAGE_BODY), fakeRes())).rejects.toMatchObject({
      code: "STREAM_READ_ONLY",
    })

    expect(createMessage).not.toHaveBeenCalled()
    expect(updateStatus).toHaveBeenCalledTimes(2)
    expect(failClaim.mock.calls.map((c) => c.slice(1))).toEqual([
      [{ workspaceId: "ws_1", sessionId: "session_1", errorMessage: "STREAM_READ_ONLY:archived" }],
    ])
    expect(releaseClaim.mock.calls.map((c) => c.slice(1))).toEqual([["ws_1", "session_1"]])
    expect(lifecycle).toHaveBeenCalledTimes(1)
  })

  it("writes the streamed sealed reply and 204s", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    const findStream = spyOn(StreamRepository, "findById").mockResolvedValue({ workspaceId: "ws_1" } as never)
    const { handlers, createMessage } = makeHandlers()
    const res = fakeRes()

    await handlers.message(req("session_1", MESSAGE_BODY), res)

    expect(res.statusCode).toBe(204)
    expect(findStream).toHaveBeenCalledWith(expect.anything(), "ws_1", "stream_1")
    expect(createMessage).toHaveBeenCalledTimes(1)
    expect(createMessage.mock.calls[0]![0]).toMatchObject({
      id: "msg_a",
      workspaceId: "ws_1",
      streamId: "stream_1",
      sessionId: "session_1",
      authorId: "persona_ariadne",
      authorType: AuthorTypes.PERSONA,
      e2eVersion: 2,
      accessibleStreamIds: ["stream_1"],
      clientMessageId: "enclave-reply:session_1:msg_a",
    })
  })
})

describe("createEnclaveSessionHandlers.pollMessages (interjection pull)", () => {
  function getReq(id: string | undefined, after?: string): Request {
    return {
      params: { id },
      query: after !== undefined ? { after } : {},
      header: (name: string) => (name === ENCLAVE_CALLBACK_TOKEN_HEADER ? CB_TOKEN : undefined),
    } as unknown as Request
  }

  it("returns sealed rows after the trigger-clamped boundary, excluding the persona's own replies", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({ workspaceId: "ws_1" } as never)
    spyOn(StreamEventRepository, "getMessageSequence").mockResolvedValue(5n)
    const list = spyOn(StreamEventRepository, "list").mockResolvedValue([
      {
        sequence: 6n,
        actorId: "usr_owner",
        actorType: "user",
        createdAt: new Date("2026-06-13T10:00:00.000Z"),
        payload: { messageId: "msg_a" },
      },
      {
        sequence: 7n,
        actorId: "persona_ariadne",
        actorType: "persona",
        createdAt: new Date("2026-06-13T10:00:01.000Z"),
        payload: { messageId: "msg_self" },
      },
    ] as never)
    spyOn(MessageRepository, "findByIds").mockResolvedValue(
      new Map([
        [
          "msg_a",
          {
            id: "msg_a",
            authorId: "usr_owner",
            authorType: "user",
            ciphertext: Buffer.from("opaque"),
            envelope: { v: 2, keyGeneration: 0, iv: "aXY=", aad: "YWFk" },
          },
        ],
        [
          "msg_self",
          {
            id: "msg_self",
            authorId: "persona_ariadne",
            authorType: "persona",
            ciphertext: Buffer.from("own-reply"),
            envelope: { v: 2, keyGeneration: 0, iv: "aXY=", aad: "YWFk" },
          },
        ],
      ]) as never
    )
    spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: "usr_owner", name: "Owner" }] as never)
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([{ id: "persona_ariadne", name: "Ariadne" }] as never)
    const { handlers } = makeHandlers()
    const res = fakeRes()

    await handlers.pollMessages(getReq("session_1", "3"), res)

    expect(list.mock.calls[0]!.slice(1)).toMatchObject([
      "ws_1",
      "stream_1",
      { afterSequence: 5n, types: ["message_created"] },
    ])
    expect(res.statusCode).toBe(200)
    expect(res.jsonBody).toEqual({
      messages: [
        {
          messageId: "msg_a",
          sequence: "6",
          authorId: "usr_owner",
          authorType: "user",
          authorName: "Owner",
          createdAt: "2026-06-13T10:00:00.000Z",
          ciphertext: Buffer.from("opaque").toString("base64"),
          envelope: { v: 2, keyGeneration: 0, iv: "aXY=", aad: "YWFk" },
        },
      ],
    })
  })
})

describe("createEnclaveSessionHandlers.namingDecision", () => {
  const RENAME_BODY = {
    action: "rename",
    confidence: 0.9,
    observedStateRevision: 4,
    observedTitleRevision: 2,
    observedMessageCount: 3,
    observedCheckpoint: 3,
    sealedReplacement: {
      ciphertext: "Y3Q=",
      envelope: {
        v: 2,
        keyGeneration: 0,
        iv: "aXY=",
        aad: Buffer.from("stream_1|name|0").toString("base64"),
      },
    },
  }

  it("atomically applies progress and a sealed generated rename", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    spyOn(db, "withTransaction").mockImplementation(((_pool: unknown, cb: (c: unknown) => unknown) => cb({})) as never)
    spyOn(StreamRepository, "findByIdForUpdateBlocking").mockResolvedValue({
      id: "stream_1",
      workspaceId: "ws_1",
      displayName: null,
      displayNameSource: "generated",
      displayNameRevision: 2,
    } as never)
    spyOn(DynamicNamingStateRepository, "find").mockResolvedValue({
      version: 4,
      claimOwnerId: "session_1",
      claimToken: "claim_1",
      claimCheckpoint: 3,
      claimTitleRevision: 2,
      lastEvaluatedMessageCount: 1,
      consecutiveKeeps: 0,
      completedAt: null,
      structureVersion: 0,
      lastEvaluatedStructureVersion: 0,
    } as never)
    spyOn(MessageRepository, "getNamingStats").mockResolvedValue({ count: 3, latestMessageAt: new Date() })
    const advance = spyOn(DynamicNamingStateRepository, "advanceOwnedClaimObservation").mockResolvedValue({
      version: 5,
    } as never)
    const apply = spyOn(DynamicNamingStateRepository, "applyDecision").mockResolvedValue({ state: {} } as never)
    const store = spyOn(E2eStreamsRepository, "updateSealedName").mockResolvedValue(true)
    spyOn(StreamRepository, "updateDisplayName").mockResolvedValue({
      id: "stream_1",
      workspaceId: "ws_1",
      displayNameRevision: 3,
    } as never)
    spyOn(StreamRepository, "findById").mockResolvedValue({
      id: "stream_1",
      workspaceId: "ws_1",
      sealedNameCiphertext: "Y3Q=",
      displayNameRevision: 3,
    } as never)
    const insert = spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)
    const { handlers } = makeHandlers()
    const res = fakeRes()

    await handlers.namingDecision(req("session_1", RENAME_BODY), res)

    expect(res.statusCode).toBe(204)
    expect(advance).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ workspaceId: "ws_1", ownerId: "session_1", token: "claim_1", expectedVersion: 4 })
    )
    expect(apply).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ workspaceId: "ws_1", token: "claim_1", expectedVersion: 5 })
    )
    expect(store).toHaveBeenCalledWith({}, "ws_1", "stream_1", expect.objectContaining({ ciphertext: "Y3Q=" }))
    expect(insert).toHaveBeenCalledWith(
      {},
      "stream:updated",
      expect.objectContaining({
        streamId: "stream_1",
        stream: expect.objectContaining({ sealedNameCiphertext: "Y3Q=" }),
      })
    )
  })

  it("rejects a replacement not sealed for the stream name slot", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    const { handlers } = makeHandlers()
    await expect(
      handlers.namingDecision(
        req("session_1", {
          ...RENAME_BODY,
          sealedReplacement: {
            ...RENAME_BODY.sealedReplacement,
            envelope: { ...RENAME_BODY.sealedReplacement.envelope, aad: "YWFk" },
          },
        }),
        fakeRes()
      )
    ).rejects.toMatchObject({ status: 400 })
  })

  it("lets a manual rename win without storing enclave output", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({ id: "stream_1", workspaceId: "ws_1" } as never)
    spyOn(db, "withTransaction").mockImplementation(((_pool: unknown, cb: (c: unknown) => unknown) => cb({})) as never)
    spyOn(StreamRepository, "findByIdForUpdateBlocking").mockResolvedValue({
      id: "stream_1",
      workspaceId: "ws_1",
      displayName: null,
      displayNameSource: "explicit",
      displayNameRevision: 3,
    } as never)
    const store = spyOn(E2eStreamsRepository, "updateSealedName").mockResolvedValue(true)
    const { handlers, releaseClaim } = makeHandlers()

    await handlers.namingDecision(req("session_1", RENAME_BODY), fakeRes())

    expect(store).not.toHaveBeenCalled()
    expect(releaseClaim).toHaveBeenCalledWith({}, "ws_1", "session_1")
  })
})

describe("createEnclaveSessionHandlers.sealedSummary", () => {
  const SUMMARY_BODY = {
    ciphertext: "Y3Q=",
    envelope: { v: 2, keyGeneration: 0, iv: "aXY=", aad: "YWFk" },
    lastSummarizedSequence: "42",
  }

  it("upserts the sealed rolling summary keyed to the stream + Ariadne with the advanced cursor", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({ id: "stream_1", workspaceId: "ws_1" } as never)
    const upsert = spyOn(ConversationSummaryRepository, "upsert").mockResolvedValue({} as never)
    const { handlers } = makeHandlers()
    const res = fakeRes()

    await handlers.sealedSummary(req("session_1", SUMMARY_BODY), res)

    expect(res.statusCode).toBe(204)
    expect(upsert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        workspaceId: "ws_1",
        streamId: "stream_1",
        personaId: ARIADNE_AGENT_ID,
        sealed: { ciphertext: "Y3Q=", envelope: SUMMARY_BODY.envelope, keyGeneration: 0 },
        lastSummarizedSequence: 42n,
      })
    )
  })
})

describe("createEnclaveSessionHandlers.complete", () => {
  it("records the sent ids, completes the session, and writes agent_session:completed to the outbox", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    const complete = spyOn(AgentSessionRepository, "completeSession").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({ workspaceId: "ws_1" } as never)
    spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([] as never)
    const tx = {} as never
    spyOn(db, "withTransaction").mockImplementation((async (_pool: unknown, fn: (client: never) => unknown) =>
      fn(tx)) as never)
    const insertEvent = spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    const insertOutbox = spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)
    spyOn(StreamEventRepository, "getMessageSequence").mockResolvedValue(5n)
    spyOn(StreamEventRepository, "getLatestUnseenUserMessage").mockResolvedValue(null)
    const { handlers, createMessage, enqueueCatchUp, completeClaim, recordUsage, releaseClaim } = makeHandlers()
    const res = fakeRes()

    await handlers.complete(req("session_1", COMPLETE_BODY), res)

    expect(res.statusCode).toBe(204)
    expect(enqueueCatchUp).not.toHaveBeenCalled()
    expect(recordUsage).not.toHaveBeenCalled()
    expect(createMessage).not.toHaveBeenCalled()
    expect(complete).toHaveBeenCalledTimes(1)
    expect(completeClaim).toHaveBeenCalledWith(tx, "ws_1", "session_1")
    expect(releaseClaim).toHaveBeenCalledWith(tx, "ws_1", "session_1")
    expect(complete.mock.calls[0]![0]).toBe(tx)
    expect(complete.mock.calls[0]!.slice(1)).toMatchObject([
      "ws_1",
      "session_1",
      { sentMessageIds: ["msg_a", "msg_b"], responseMessageId: "msg_a" },
    ])
    expect(insertEvent.mock.calls[0]![1]).toMatchObject({
      streamId: "stream_1",
      eventType: "agent_session:completed",
      payload: { sessionId: "session_1", messageCount: 2 },
    })
    expect(insertOutbox.mock.calls[0]![1]).toBe("agent_session:completed")
  })

  it("records the turn's token + cost usage against the workspace and invoking user", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    spyOn(AgentSessionRepository, "completeSession").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({ workspaceId: "ws_1" } as never)
    spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([] as never)
    const tx = {} as never
    spyOn(db, "withTransaction").mockImplementation((async (_pool: unknown, fn: (client: never) => unknown) =>
      fn(tx)) as never)
    spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)
    spyOn(StreamEventRepository, "getMessageSequence").mockResolvedValue(5n)
    spyOn(StreamEventRepository, "getLatestUnseenUserMessage").mockResolvedValue(null)
    spyOn(MessageRepository, "findById").mockResolvedValue({ authorId: "usr_owner" } as never)
    const { handlers, recordUsage } = makeHandlers()
    const res = fakeRes()

    await handlers.complete(req("session_1", COMPLETE_BODY_WITH_USAGE), res)

    expect(res.statusCode).toBe(204)
    expect(recordUsage).toHaveBeenCalledTimes(1)
    expect(recordUsage.mock.calls[0]![0]).toMatchObject({
      workspaceId: "ws_1",
      userId: "usr_owner",
      sessionId: "session_1",
      functionId: "enclave-agent-loop",
      model: "anthropic/claude-sonnet-4.6",
      provider: "openrouter",
      origin: "user",
      usage: { promptTokens: 1200, completionTokens: 340, totalTokens: 1540, cost: 0.0123 },
    })
  })

  it("does not record usage when the completion lost the RUNNING→COMPLETED race", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    spyOn(AgentSessionRepository, "completeSession").mockResolvedValue(null)
    spyOn(StreamRepository, "findById").mockResolvedValue({ workspaceId: "ws_1" } as never)
    const tx = {} as never
    spyOn(db, "withTransaction").mockImplementation((async (_pool: unknown, fn: (client: never) => unknown) =>
      fn(tx)) as never)
    const findMessage = spyOn(MessageRepository, "findById")
    const insertEvent = spyOn(StreamEventRepository, "insert")
    const { handlers, recordUsage, emit } = makeHandlers()
    const res = fakeRes()

    await handlers.complete(req("session_1", COMPLETE_BODY_WITH_USAGE), res)

    expect(res.statusCode).toBe(204)
    expect(recordUsage).not.toHaveBeenCalled()
    expect(findMessage).not.toHaveBeenCalled()
    expect(insertEvent).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
  })

  it("dispatches a catch-up enclave turn for a user message that arrived mid-turn", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    spyOn(AgentSessionRepository, "completeSession").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({ workspaceId: "ws_1" } as never)
    spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([] as never)
    const tx = {} as never
    spyOn(db, "withTransaction").mockImplementation((async (_pool: unknown, fn: (client: never) => unknown) =>
      fn(tx)) as never)
    spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)
    spyOn(StreamEventRepository, "getMessageSequence").mockResolvedValue(5n)
    spyOn(StreamEventRepository, "getLatestUnseenUserMessage").mockResolvedValue({
      messageId: "msg_new",
      authorId: "usr_1",
      sequence: 9n,
    })
    const { handlers, enqueueCatchUp } = makeHandlers()
    const res = fakeRes()

    await handlers.complete(req("session_1", COMPLETE_BODY), res)

    expect(res.statusCode).toBe(204)
    expect(enqueueCatchUp).toHaveBeenCalledTimes(1)
    expect(enqueueCatchUp.mock.calls[0]![1]).toMatchObject({
      workspaceId: "ws_1",
      streamId: "stream_1",
      rootStreamId: "stream_1",
      messageId: "msg_new",
      triggeredBy: "usr_1",
    })
  })

  it("does not enqueue catch-up work when the unseen author lost write authority", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    spyOn(AgentSessionRepository, "completeSession").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({ id: "stream_1", workspaceId: "ws_1" } as never)
    spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([] as never)
    const tx = {} as never
    spyOn(db, "withTransaction").mockImplementation((async (_pool: unknown, fn: (client: never) => unknown) =>
      fn(tx)) as never)
    spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)
    spyOn(StreamEventRepository, "getMessageSequence").mockResolvedValue(5n)
    spyOn(StreamEventRepository, "getLatestUnseenUserMessage").mockResolvedValue({
      messageId: "msg_new",
      authorId: "usr_removed",
      sequence: 9n,
    })
    const { handlers, enqueueCatchUp } = makeHandlers()
    ;(streamsModule.assertStreamWritable as ReturnType<typeof mock>).mockRejectedValue(
      new HttpError("read only", {
        status: 403,
        code: "STREAM_READ_ONLY",
        details: { reason: "not_a_member" },
      })
    )

    await handlers.complete(req("session_1", COMPLETE_BODY), fakeRes())

    expect(enqueueCatchUp).not.toHaveBeenCalled()
    expect(streamsModule.assertStreamWritable).toHaveBeenCalledWith(tx, {
      workspaceId: "ws_1",
      streamId: "stream_1",
      principal: { kind: "user", userId: "usr_removed" },
    })
  })
})

describe("createEnclaveSessionHandlers.complete with a sealed transcript", () => {
  const THREAD = { id: "thread_1", workspaceId: "ws_1", rootStreamId: "stream_1" }
  const transcriptAad = (sessionId: string, keyGeneration: number, streamId = THREAD.id) =>
    bytesToBase64(buildTranscriptAad({ rootStreamId: "stream_1", streamId, sessionId, keyGeneration }))
  const sealedTranscript = (over: { aad?: string; keyGeneration?: number; ciphertext?: string } = {}) => ({
    ciphertext: over.ciphertext ?? "Y3Q=",
    envelope: {
      v: 2,
      keyGeneration: over.keyGeneration ?? 3,
      iv: "aXY=",
      aad: over.aad ?? transcriptAad("session_1", 3),
    },
  })

  async function completeWith(body: Record<string, unknown>) {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue({
      ...SESSION!,
      streamId: THREAD.id,
      replyKeyGeneration: 3,
      lastSeenSequence: 7n,
    } as typeof SESSION)
    const complete = spyOn(AgentSessionRepository, "completeSession").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue(THREAD as never)
    spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([] as never)
    spyOn(db, "withTransaction").mockImplementation((async (_pool: unknown, fn: (client: never) => unknown) =>
      fn({} as never)) as never)
    spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)
    spyOn(StreamEventRepository, "getMessageSequence").mockResolvedValue(7n)
    spyOn(StreamEventRepository, "getLatestUnseenUserMessage").mockResolvedValue(null)
    const { handlers } = makeHandlers()
    const res = fakeRes()
    await handlers.complete(req("session_1", { ...COMPLETE_BODY, ...body }), res)
    expect(res.statusCode).toBe(204)
    return complete.mock.calls[0]![3]
  }

  it("should store the transcript when it is sealed for this session under the reply generation", async () => {
    const stored = await completeWith({ sealedTranscript: sealedTranscript() })
    expect(stored.sealedTranscript).toEqual(sealedTranscript())
  })

  it("should complete without the transcript when it is sealed for another session", async () => {
    const stored = await completeWith({ sealedTranscript: sealedTranscript({ aad: transcriptAad("session_2", 3) }) })
    expect(stored.sealedTranscript).toBeNull()
  })

  it("should complete without the transcript when it is sealed for a sibling thread", async () => {
    const stored = await completeWith({
      sealedTranscript: sealedTranscript({ aad: transcriptAad("session_1", 3, "thread_2") }),
    })
    expect(stored.sealedTranscript).toBeNull()
  })

  it("should complete without the transcript when it uses another key generation", async () => {
    const stored = await completeWith({
      sealedTranscript: sealedTranscript({ keyGeneration: 2, aad: transcriptAad("session_1", 2) }),
    })
    expect(stored.sealedTranscript).toBeNull()
  })

  it("should complete without the transcript when it exceeds the replay budget", async () => {
    const oversized = Buffer.alloc(ENCLAVE_TRANSCRIPT_REPLAY_BUDGET_BYTES + 1).toString("base64")
    const stored = await completeWith({ sealedTranscript: sealedTranscript({ ciphertext: oversized }) })
    expect(stored.sealedTranscript).toBeNull()
  })

  it("should complete without the transcript when it is malformed", async () => {
    const stored = await completeWith({ sealedTranscript: { ciphertext: "not base64!" } })
    expect(stored.sealedTranscript).toBeNull()
  })

  it("should record the later of the shown and the reported sequence when the enclave read further", async () => {
    expect((await completeWith({ lastProcessedSequence: "12" })).lastSeenSequence).toBe(12n)
  })

  it("should keep the shown sequence when the enclave reports none", async () => {
    expect((await completeWith({})).lastSeenSequence).toBe(7n)
  })
})

describe("createEnclaveSessionHandlers.fail", () => {
  const FAIL_BODY = { errorName: "AbortError" }

  it("marks the session FAILED with the scrubbed classification and emits the failed lifecycle", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({ workspaceId: "ws_1" } as never)
    spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([] as never)
    const tx = {} as never
    spyOn(db, "withTransaction").mockImplementation((async (_pool: unknown, fn: (client: never) => unknown) =>
      fn(tx)) as never)
    const updateStatus = spyOn(AgentSessionRepository, "updateStatus").mockResolvedValue(SESSION)
    const insertEvent = spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    const insertOutbox = spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)
    const { handlers, failClaim, releaseClaim } = makeHandlers()
    const res = fakeRes()

    await handlers.fail(req("session_1", FAIL_BODY), res)

    expect(res.statusCode).toBe(204)
    expect(failClaim.mock.calls[0]![0]).toBe(tx)
    expect(failClaim.mock.calls.map((c) => c.slice(1))).toEqual([
      [{ workspaceId: "ws_1", sessionId: "session_1", errorMessage: "Enclave session failed: AbortError" }],
    ])
    expect(releaseClaim).toHaveBeenCalledWith(tx, "ws_1", "session_1")
    expect(updateStatus.mock.calls[0]!.slice(1)).toMatchObject([
      "ws_1",
      "session_1",
      AgentSessionStatuses.FAILED,
      { error: "Enclave session failed: AbortError", onlyIfStatus: AgentSessionStatuses.RUNNING },
    ])
    expect(insertEvent.mock.calls[0]![1]).toMatchObject({
      streamId: "stream_1",
      eventType: "agent_session:failed",
      payload: { sessionId: "session_1", error: "Enclave session failed: AbortError" },
    })
    expect(insertOutbox.mock.calls[0]![1]).toBe("agent_session:failed")
  })
})

describe("createEnclaveSessionHandlers.stepStarted", () => {
  it("opens an in-flight row (no completedAt) + current_step_type in one tx, broadcasts step:started + progress", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({ workspaceId: "ws_1" } as never)
    const tx = {} as never
    spyOn(db, "withTransaction").mockImplementation((async (_pool: unknown, fn: (client: never) => unknown) =>
      fn(tx)) as never)
    const append = spyOn(AgentSessionRepository, "appendStep").mockResolvedValue({
      id: "step_b",
      sessionId: "session_1",
      stepNumber: 2,
      stepType: "web_search",
      contentCiphertext: null,
      contentEnvelope: null,
      startedAt: new Date("2026-05-30T00:00:00.000Z"),
      completedAt: null,
    } as never)
    const stepType = spyOn(AgentSessionRepository, "updateCurrentStepType").mockResolvedValue(undefined)
    const { handlers, io, emit } = makeHandlers()
    const res = fakeRes()

    await handlers.stepStarted(req("session_1", STEP_START_BODY), res)

    expect(res.statusCode).toBe(204)
    expect(append.mock.calls[0]![0]).toBe(tx)
    expect(append.mock.calls[0]![1]).toBe("ws_1")
    expect(append.mock.calls[0]![2]).toMatchObject({ id: "step_b", stepType: "web_search" })
    expect((append.mock.calls[0]![2] as { completedAt?: Date }).completedAt).toBeUndefined()
    expect(stepType).toHaveBeenCalledWith(tx, "ws_1", "session_1", "web_search")

    expect(io.to).toHaveBeenCalledWith("ws:ws_1:agent_session:session_1")
    expect(emit.mock.calls.some((c) => c[0] === "agent_session:step:started")).toBe(true)
    expect(io.to).toHaveBeenCalledWith("ws:ws_1:stream:stream_1")
    const progress = emit.mock.calls.find((c) => c[0] === "agent_session:progress")
    expect(progress?.[1]).toMatchObject({ sessionId: "session_1", currentStepType: "web_search" })
  })
})

describe("createEnclaveSessionHandlers.steps", () => {
  it("finalizes the in-flight step in place (sealed content + completedAt), broadcasts step:completed, and 204s", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({ workspaceId: "ws_1" } as never)
    const update = spyOn(AgentSessionRepository, "updateStep").mockResolvedValue({
      id: "step_a",
      sessionId: "session_1",
      stepNumber: 1,
      stepType: "thinking",
      contentCiphertext: "Y3Q=",
      contentEnvelope: STEP_BODY.envelope,
      startedAt: new Date("2026-05-30T00:00:00.000Z"),
      completedAt: new Date("2026-05-30T00:00:01.500Z"),
    } as never)
    const append = spyOn(AgentSessionRepository, "appendStep")
    const { handlers, io, emit } = makeHandlers()
    const res = fakeRes()

    await handlers.steps(req("session_1", STEP_BODY), res)

    expect(res.statusCode).toBe(204)
    expect(append).not.toHaveBeenCalled()
    expect(update.mock.calls[0]![0]).toBeDefined()
    expect(update.mock.calls[0]![1]).toBe("ws_1")
    expect(update.mock.calls[0]![2]).toBe("step_a")
    expect(update.mock.calls[0]![3]).toMatchObject({
      contentCiphertext: "Y3Q=",
      contentEnvelope: STEP_BODY.envelope,
    })
    expect((update.mock.calls[0]![3] as { completedAt?: Date }).completedAt).toBeInstanceOf(Date)

    expect(io.to).toHaveBeenCalledWith("ws:ws_1:agent_session:session_1")
    expect(emit.mock.calls[0]![0]).toBe("agent_session:step:completed")
    const emitted = emit.mock.calls[0]![1] as { sessionId: string; step: Record<string, unknown> }
    expect(emitted.step).toMatchObject({ id: "step_a", stepType: "thinking", contentCiphertext: "Y3Q=" })
    expect(emit.mock.calls.some((c) => c[0] === "agent_session:progress")).toBe(false)
  })
})

describe("createEnclaveSessionHandlers.substep", () => {
  const SUBSTEP_BODY = {
    stepType: "research",
    ciphertext: "Y3Q=",
    envelope: { v: 2, keyGeneration: 0, iv: "aXY=", aad: "YWFk" },
  }

  it("broadcasts the sealed phase to the stream + session rooms without persisting (no snapshot)", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({ workspaceId: "ws_1" } as never)
    const update = spyOn(AgentSessionRepository, "updateStep")
    const { handlers, io, emit } = makeHandlers()
    const res = fakeRes()

    await handlers.substep(req("session_1", SUBSTEP_BODY), res)

    expect(res.statusCode).toBe(204)
    expect(update).not.toHaveBeenCalled()
    expect(io.to).toHaveBeenCalledWith("ws:ws_1:stream:stream_1")
    expect(io.to).toHaveBeenCalledWith("ws:ws_1:agent_session:session_1")
    expect(emit.mock.calls.every((c) => c[0] === "agent_session:substep")).toBe(true)
    expect((emit.mock.calls[0]![1] as { ciphertext: string }).ciphertext).toBe("Y3Q=")
  })
})

describe("createEnclaveSessionHandlers.heartbeat", () => {
  it("refreshes the heartbeat, renews the claim, and answers abort: false", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    const beat = spyOn(AgentSessionRepository, "updateHeartbeat").mockResolvedValue(undefined)
    const renewLease = spyOn(DynamicNamingStateRepository, "renewOwnedClaimLease").mockResolvedValue(0)
    const { handlers, renewClaim } = makeHandlers()
    const res = fakeRes()
    await handlers.heartbeat(req("session_1", {}), res)
    expect(beat).toHaveBeenCalledWith(pool, "ws_1", "session_1")
    expect(renewLease).toHaveBeenCalledWith(
      pool,
      expect.objectContaining({ workspaceId: "ws_1", ownerId: "session_1" })
    )
    expect(renewClaim).toHaveBeenCalledWith(pool, {
      workspaceId: "ws_1",
      sessionId: "session_1",
      claimTtlSeconds: ENCLAVE_CLAIM_TTL_SECONDS,
    })
    expect(res.statusCode).toBe(200)
    expect(res.jsonBody).toEqual({ abort: false })
  })
})

describe("createEnclaveSessionHandlers callback binding (Phase 2.4b)", () => {
  const BOUND_SESSION = {
    ...SESSION!,
    replyKeyGeneration: 0,
  } as typeof SESSION

  const tokenHeader = (token: string) => ({ [ENCLAVE_CALLBACK_TOKEN_HEADER]: token })

  it("403s a mismatched token without writing anything", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(BOUND_SESSION)
    const { handlers, createMessage } = makeHandlers()
    await expect(
      handlers.message(req("session_1", MESSAGE_BODY, tokenHeader("cbtok_evil")), fakeRes())
    ).rejects.toMatchObject({ status: 403, code: "CALLBACK_TOKEN_MISMATCH" })
    expect(createMessage).not.toHaveBeenCalled()
  })

  it("403s a presented token when the session row carries none", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue({
      ...SESSION!,
      callbackTokenHash: null,
    } as typeof SESSION)
    const { handlers } = makeHandlers()
    await expect(
      handlers.message(req("session_1", MESSAGE_BODY, tokenHeader("cbtok_any")), fakeRes())
    ).rejects.toMatchObject({ status: 403, code: "CALLBACK_TOKEN_MISMATCH" })
  })

  it("accepts the matching token and writes the reply", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(BOUND_SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({ workspaceId: "ws_1" } as never)
    const { handlers, createMessage } = makeHandlers()
    const res = fakeRes()
    await handlers.message(req("session_1", MESSAGE_BODY, tokenHeader("cbtok_good")), res)
    expect(res.statusCode).toBe(204)
    expect(createMessage).toHaveBeenCalled()
  })

  it("403s an absent token without writing anything — rollout tolerance is over", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(BOUND_SESSION)
    const { handlers, createMessage } = makeHandlers()
    await expect(handlers.message(req("session_1", MESSAGE_BODY, {}), fakeRes())).rejects.toMatchObject({
      status: 403,
      code: "CALLBACK_TOKEN_MISSING",
    })
    expect(createMessage).not.toHaveBeenCalled()
  })

  it("rejects a wrong-generation seal loudly instead of persisting an undecryptable reply", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue({
      ...BOUND_SESSION!,
      replyKeyGeneration: 2,
    } as typeof SESSION)
    const { handlers, createMessage } = makeHandlers()
    await expect(
      handlers.message(req("session_1", MESSAGE_BODY, tokenHeader("cbtok_good")), fakeRes())
    ).rejects.toMatchObject({ status: 400, code: "E2E_WRONG_KEY_GENERATION" })
    expect(createMessage).not.toHaveBeenCalled()
  })

  it("rejects a wrong-generation sealed step", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue({
      ...BOUND_SESSION!,
      replyKeyGeneration: 1,
    } as typeof SESSION)
    const { handlers } = makeHandlers()
    await expect(
      handlers.steps(req("session_1", STEP_BODY, tokenHeader("cbtok_good")), fakeRes())
    ).rejects.toMatchObject({ status: 400, code: "E2E_WRONG_KEY_GENERATION" })
  })

  const ENVELOPE = { v: 2, keyGeneration: 0, iv: "aXY=", aad: "YWFk" }
  const mismatchCases: [keyof ReturnType<typeof makeHandlers>["handlers"], unknown][] = [
    ["sealedSummary", { ciphertext: "Y3Q=", envelope: ENVELOPE, lastSummarizedSequence: "1" }],
    ["stepStarted", STEP_START_BODY],
    ["substep", { stepType: "web_search", ciphertext: "Y3Q=", envelope: ENVELOPE }],
    ["complete", COMPLETE_BODY],
    ["fail", { errorName: "Error" }],
  ]
  for (const [handlerName, body] of mismatchCases) {
    it(`binds ${String(handlerName)} — a wrong token is 403 with nothing written or broadcast`, async () => {
      spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(BOUND_SESSION)
      const tx = spyOn(db, "withTransaction")
      const { handlers, emit, createMessage } = makeHandlers()
      await expect(
        handlers[handlerName](req("session_1", body, tokenHeader("cbtok_evil")), fakeRes())
      ).rejects.toMatchObject({ status: 403, code: "CALLBACK_TOKEN_MISMATCH" })
      expect(tx).not.toHaveBeenCalled()
      expect(emit).not.toHaveBeenCalled()
      expect(createMessage).not.toHaveBeenCalled()
    })
  }
})
