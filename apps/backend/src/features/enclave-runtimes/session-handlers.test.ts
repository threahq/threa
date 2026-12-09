import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import type { Server } from "socket.io"
import { AuthorTypes, ENCLAVE_CALLBACK_TOKEN_HEADER } from "@threahq/types"
import * as db from "../../db"
import { HttpError } from "../../lib/errors"
import {
  AgentSessionRepository,
  ARIADNE_AGENT_ID,
  ConversationSummaryRepository,
  PersonaRepository,
  SessionStatuses,
  hashCallbackToken,
} from "../agents"
import { UserRepository } from "../workspaces"
import { StreamRepository, StreamEventRepository } from "../streams"
import * as streamsModule from "../streams"
import { E2eStreamsRepository } from "../e2e-streams"
import { OutboxRepository } from "../../lib/outbox"
import { MessageRepository, type EventService } from "../messaging"
import { DynamicNamingStateRepository } from "../dynamic-naming"
import type { AICostServiceLike } from "../ai-usage"
import { createEnclaveSessionHandlers } from "./session-handlers"
import { ENCLAVE_CLAIM_TTL_SECONDS, EnclaveInvocationsRepository } from "./invocations-repository"

// A bare stand-in, but with a `query` so the catch-up's wake-up NOTIFY (fired by
// enqueueEnclaveInvocation when a reopen produces work) has somewhere to land.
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

// Callbacks are token-bound (Phase 2.4b, reject-if-absent): the default
// request carries the session's token so handler tests exercise the
// authenticated path. Binding tests override `headers` ({} = absent token).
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
  status: SessionStatuses.RUNNING,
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

// A tool's step:start — no content yet (the result isn't known), so ciphertext +
// envelope are absent. Only stepType + stepId travel.
const STEP_START_BODY = {
  stepId: "step_b",
  stepType: "web_search",
}

afterEach(() => mock.restore())

// Fake socket server exposing the `emit` spy so step-broadcast assertions can
// observe the relayed payload (io is required — the API process always has it).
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
  // The claim-lifecycle writes ride the session callbacks (§2.7); stub the
  // repository seam so handler tests stay DB-free and can assert the flips.
  const renewClaim = spyOn(EnclaveInvocationsRepository, "renewBySession").mockResolvedValue(undefined)
  const completeClaim = spyOn(EnclaveInvocationsRepository, "completeBySession").mockResolvedValue(undefined)
  const failClaim = spyOn(EnclaveInvocationsRepository, "failBySession").mockResolvedValue(undefined)
  const enqueueCatchUp = spyOn(EnclaveInvocationsRepository, "insertOrReopen").mockResolvedValue(true)
  return {
    handlers: createEnclaveSessionHandlers({ pool, eventService, io, costService }),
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
      .mockResolvedValueOnce({ ...SESSION, status: SessionStatuses.FAILED } as never)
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
      sessionId: "session_1", // stamped for session→messages reverse lookup / cleanup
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
    // Trigger at 5; the enclave asked for messages after 3, so the floor clamps up.
    spyOn(StreamEventRepository, "getMessageSequence").mockResolvedValue(5n)
    const list = spyOn(StreamEventRepository, "list").mockResolvedValue([
      {
        sequence: 6n,
        actorId: "usr_owner",
        actorType: "user",
        createdAt: new Date("2026-06-13T10:00:00.000Z"),
        payload: { messageId: "msg_a" },
      },
      // The session's own persona reply — must be dropped, never re-injected.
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

    // Clamped to the trigger sequence (5), not the requested 3.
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
  it("records the sent ids, completes the session, and emits agent_session:completed", async () => {
    spyOn(AgentSessionRepository, "findByIdForCallback").mockResolvedValue(SESSION)
    const complete = spyOn(AgentSessionRepository, "completeSession").mockResolvedValue(SESSION)
    spyOn(StreamRepository, "findById").mockResolvedValue({ workspaceId: "ws_1" } as never)
    spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([] as never)
    const tx = {} as never
    spyOn(db, "withTransaction").mockImplementation((async (_pool: unknown, fn: (client: never) => unknown) =>
      fn(tx)) as never)
    const insertEvent = spyOn(StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
    const insertOutbox = spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)
    // No user message arrived during the turn → no follow-up dispatch.
    spyOn(StreamEventRepository, "getMessageSequence").mockResolvedValue(5n)
    spyOn(StreamEventRepository, "getLatestUnseenUserMessage").mockResolvedValue(null)
    const { handlers, createMessage, io, emit, enqueueCatchUp, completeClaim, recordUsage, releaseClaim } =
      makeHandlers()
    const res = fakeRes()

    await handlers.complete(req("session_1", COMPLETE_BODY), res)

    expect(res.statusCode).toBe(204)
    expect(enqueueCatchUp).not.toHaveBeenCalled() // nothing unseen → no catch-up turn
    expect(recordUsage).not.toHaveBeenCalled() // no usage in the ack → nothing to record
    expect(createMessage).not.toHaveBeenCalled() // replies were already streamed via /messages
    expect(complete).toHaveBeenCalledTimes(1)
    // The turn's claim flips with the session, in the same transaction (INV-7).
    expect(completeClaim).toHaveBeenCalledWith(tx, "ws_1", "session_1")
    expect(releaseClaim).toHaveBeenCalledWith(tx, "ws_1", "session_1")
    // Completion + event are one atomic transaction (INV-7): completeSession runs
    // on the tx client, not the bare pool.
    expect(complete.mock.calls[0]![0]).toBe(tx)
    expect(complete.mock.calls[0]!.slice(1)).toMatchObject([
      "ws_1",
      "session_1",
      { sentMessageIds: ["msg_a", "msg_b"], responseMessageId: "msg_a" },
    ])
    // The completed lifecycle event is what clears the inline stream-view trace
    // (the agent-activity store) — emitted via a stream event + outbox, like in-process.
    expect(insertEvent.mock.calls[0]![1]).toMatchObject({
      streamId: "stream_1",
      eventType: "agent_session:completed",
      payload: { sessionId: "session_1", messageCount: 2 },
    })
    expect(insertOutbox.mock.calls[0]![1]).toBe("agent_session:completed")
    // And a live-open trace dialog (session room) is transitioned to completed.
    expect(io.to).toHaveBeenCalledWith("ws:ws_1:agent_session:session_1")
    expect(emit.mock.calls.some((c) => c[0] === "agent_session:completed")).toBe(true)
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
    // The invoking user is the trigger message's author (the session stores only its id).
    spyOn(MessageRepository, "findById").mockResolvedValue({ authorId: "usr_owner" } as never)
    const { handlers, recordUsage } = makeHandlers()
    const res = fakeRes()

    await handlers.complete(req("session_1", COMPLETE_BODY_WITH_USAGE), res)

    expect(res.statusCode).toBe(204)
    expect(recordUsage).toHaveBeenCalledTimes(1)
    // Same recording path companion turns use (#9): attributed to the workspace +
    // invoking user with origin "user". Provider is re-derived from the bare
    // OpenRouter model id; cost is OpenRouter's billed USD — accounting, never
    // content (INV-E7).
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
    // Lost the gated transition to a concurrent redelivery.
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
    expect(recordUsage).not.toHaveBeenCalled() // gated on the won transition → no double-charge
    expect(findMessage).not.toHaveBeenCalled()
    expect(insertEvent).not.toHaveBeenCalled() // no double-emit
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
    // The trigger was at sequence 5; a user message landed at 9 while the turn ran.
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
    // The suppressed message's invocation is reopened (it was completed as a
    // no-op by the one-running guard at claim time), so the enclave's next
    // poll picks the catch-up turn straight off the claim queue.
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
    const { handlers, io, emit, failClaim, releaseClaim } = makeHandlers()
    const res = fakeRes()

    await handlers.fail(req("session_1", FAIL_BODY), res)

    expect(res.statusCode).toBe(204)
    // The turn's claim is terminal-failed with the session, in the SAME
    // transaction as the RUNNING→FAILED flip (INV-7) — a loop error is not
    // retried (same semantics the push transport had).
    expect(failClaim.mock.calls[0]![0]).toBe(tx)
    expect(failClaim.mock.calls.map((c) => c.slice(1))).toEqual([
      [{ workspaceId: "ws_1", sessionId: "session_1", errorMessage: "Enclave session failed: AbortError" }],
    ])
    expect(releaseClaim).toHaveBeenCalledWith(tx, "ws_1", "session_1")
    // FAILED is gated on the RUNNING→FAILED transition and carries the scrubbed
    // classification — the error's class name, never plaintext content (INV-E7).
    expect(updateStatus.mock.calls[0]!.slice(1)).toMatchObject([
      "ws_1",
      "session_1",
      SessionStatuses.FAILED,
      { error: "Enclave session failed: AbortError", onlyIfStatus: SessionStatuses.RUNNING },
    ])
    // The failed lifecycle event/outbox is what clears the inline indicator.
    expect(insertEvent.mock.calls[0]![1]).toMatchObject({
      streamId: "stream_1",
      eventType: "agent_session:failed",
      payload: { sessionId: "session_1", error: "Enclave session failed: AbortError" },
    })
    expect(insertOutbox.mock.calls[0]![1]).toBe("agent_session:failed")
    // And a live-open trace dialog (session room) is transitioned to failed.
    expect(io.to).toHaveBeenCalledWith("ws:ws_1:agent_session:session_1")
    expect(emit.mock.calls.some((c) => c[0] === "agent_session:failed")).toBe(true)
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
    // The row is opened in-progress — no completedAt — so the dialog renders it live.
    expect(append.mock.calls[0]![0]).toBe(tx)
    expect(append.mock.calls[0]![1]).toBe("ws_1")
    expect(append.mock.calls[0]![2]).toMatchObject({ id: "step_b", stepType: "web_search" })
    expect((append.mock.calls[0]![2] as { completedAt?: Date }).completedAt).toBeUndefined()
    expect(stepType).toHaveBeenCalledWith(tx, "ws_1", "session_1", "web_search")

    expect(io.to).toHaveBeenCalledWith("ws:ws_1:agent_session:session_1")
    expect(emit.mock.calls.some((c) => c[0] === "agent_session:step:started")).toBe(true)
    // Inline indicator advances at step *start* (mirrors in-process startStep).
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
    // Updates the existing row in place — no insert on the happy path.
    expect(append).not.toHaveBeenCalled()
    expect(update.mock.calls[0]![0]).toBeDefined()
    expect(update.mock.calls[0]![1]).toBe("ws_1")
    expect(update.mock.calls[0]![2]).toBe("step_a")
    expect(update.mock.calls[0]![3]).toMatchObject({
      contentCiphertext: "Y3Q=", // sealed content — the server never holds plaintext (INV-E7)
      contentEnvelope: STEP_BODY.envelope,
    })
    expect((update.mock.calls[0]![3] as { completedAt?: Date }).completedAt).toBeInstanceOf(Date)

    expect(io.to).toHaveBeenCalledWith("ws:ws_1:agent_session:session_1")
    expect(emit.mock.calls[0]![0]).toBe("agent_session:step:completed")
    const emitted = emit.mock.calls[0]![1] as { sessionId: string; step: Record<string, unknown> }
    expect(emitted.step).toMatchObject({ id: "step_a", stepType: "thinking", contentCiphertext: "Y3Q=" })
    // No progress on the happy path — the indicator already advanced at step:started.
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
    expect(update).not.toHaveBeenCalled() // broadcast-only — no step row to persist onto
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
    // A healthy long turn keeps its claim out of the claimable set.
    expect(renewClaim).toHaveBeenCalledWith(pool, {
      workspaceId: "ws_1",
      sessionId: "session_1",
      claimTtlSeconds: ENCLAVE_CLAIM_TTL_SECONDS,
    })
    expect(res.statusCode).toBe(200)
    expect(res.jsonBody).toEqual({ abort: false })
  })
})

// Phase 2.4b (E2EE-21): callbacks bind to the session's assigned runner via the
// dispatch-minted token, and a seal under the wrong generation is rejected
// loudly instead of persisting a permanently undecryptable row.
describe("createEnclaveSessionHandlers callback binding (Phase 2.4b)", () => {
  // The row stores only the digest; the runner echoes the cleartext.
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
      // MESSAGE_BODY seals under keyGeneration 0; the session expects 2.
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

  // Every guarded callback route consults the same chokepoint; these pin the
  // per-handler wiring so a regression on any one route fails this file.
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
