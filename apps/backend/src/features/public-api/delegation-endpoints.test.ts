import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Request, Response } from "express"
import type { Pool, PoolClient } from "pg"
import { AuthorTypes, DelegationStatuses, THREA_CALLBACK_TOKEN_HEADER } from "@threahq/types"
import * as db from "../../db"
import * as streams from "../streams"
import { E2eStreamsRepository } from "../e2e-streams"
import { hashCallbackToken } from "../agents"
import type { BotChannelService } from "../api-keys"
import type { DelegatedTask, DelegationService } from "../delegations"
import type { BotAccessRequestService } from "../bot-access-requests"
import { MessageRepository, type EventService } from "../messaging"
import type { StreamService } from "../streams"
import { createDelegationPublicApiHandlers } from "./delegation-handlers"
import { createDelegationCompletionService } from "./delegation-completion-service"

const NOW = new Date("2026-07-10T12:00:00.000Z")

function makeDelegation(overrides: Partial<DelegatedTask> = {}): DelegatedTask {
  return {
    id: "dlg_1",
    workspaceId: "ws_1",
    streamId: "stream_1",
    sessionId: null,
    sourceConversationId: null,
    createdByKind: "persona",
    createdById: "persona_system_ariadne",
    title: "Add rate limiting",
    brief: "Do the thing. Done when tests pass.",
    contextRefs: ["memo:memo_1"],
    status: DelegationStatuses.OPEN,
    claimTokenHash: null,
    claimIdempotencyKey: null,
    claimExpiresAt: null,
    claimedByLabel: null,
    resultMessageId: null,
    statusNote: null,
    createdAt: NOW,
    updatedAt: NOW,
    statusChangedAt: NOW,
    ...overrides,
  }
}

function createResponse() {
  const payloads: unknown[] = []
  const res = {
    json: mock((payload: unknown) => {
      payloads.push(payload)
      return res
    }),
    status: mock(() => res),
  } as unknown as Response
  return { res, payloads }
}

interface RequestOptions {
  userKey?: boolean
  botKey?: boolean
  token?: string
  body?: unknown
  query?: unknown
  apiVersion?: "2026-07-12" | "2026-07-22"
}

function makeRequest({
  userKey = true,
  botKey = false,
  token,
  body = {},
  query = {},
  apiVersion = "2026-07-22",
}: RequestOptions = {}) {
  return {
    workspaceId: "ws_1",
    params: { delegationId: "dlg_1" },
    body,
    query,
    apiVersion,
    user: userKey ? { id: "usr_1", name: "Kris" } : undefined,
    userApiKey: userKey ? { id: "uak_1", workspaceId: "ws_1", userId: "usr_1", scopes: new Set() } : undefined,
    botApiKey: botKey ? { id: "bak_1", workspaceId: "ws_1", botId: "bot_1", scopes: new Set() } : undefined,
    header: (name: string) => (name === THREA_CALLBACK_TOKEN_HEADER ? token : undefined),
  } as unknown as Request
}

function makeHandlers(overrides: {
  delegationService?: Partial<DelegationService>
  eventService?: Partial<EventService>
  streamService?: Partial<StreamService>
  botChannelService?: Partial<BotChannelService>
  botAccessRequestService?: Partial<BotAccessRequestService>
}) {
  const pool = { __pool: true } as unknown as Pool
  const delegationService = (overrides.delegationService ?? {}) as DelegationService
  const streamService = (overrides.streamService ?? {}) as StreamService
  return createDelegationPublicApiHandlers({
    pool,
    delegationService,
    delegationCompletionService: createDelegationCompletionService({
      pool,
      delegationService,
      eventService: (overrides.eventService ?? {}) as EventService,
      streamService,
    }),
    streamService,
    botChannelService: (overrides.botChannelService ?? {}) as BotChannelService,
    botAccessRequestService: (overrides.botAccessRequestService ?? {}) as BotAccessRequestService,
  })
}

afterEach(() => mock.restore())

describe("delegation public API — key + token gates", () => {
  it("401s every endpoint without any API key context", async () => {
    const handlers = makeHandlers({})
    const { res } = createResponse()
    const bareReq = makeRequest({ userKey: false, botKey: false })
    for (const handler of [
      handlers.listDelegations,
      handlers.getDelegation,
      handlers.claimDelegation,
      handlers.releaseDelegation,
      handlers.heartbeatDelegation,
      handlers.reportDelegationStatus,
      handlers.completeDelegation,
      handlers.failDelegation,
    ]) {
      await expect(handler(bareReq, res)).rejects.toMatchObject({ status: 401 })
    }
  })
})

describe("listDelegations", () => {
  it("returns only open delegations in streams the key's user can access", async () => {
    const listOpen = mock(async () => [
      makeDelegation({ id: "dlg_visible", streamId: "stream_ok" }),
      makeDelegation({ id: "dlg_hidden", streamId: "stream_secret" }),
    ])
    spyOn(streams, "listAccessibleStreamIds").mockResolvedValue(new Set(["stream_ok"]))
    const handlers = makeHandlers({ delegationService: { listOpen } })
    const { res, payloads } = createResponse()

    await handlers.listDelegations(makeRequest(), res)

    const data = (payloads[0] as { data: Array<{ id: string }> }).data
    expect(data.map((d) => d.id)).toEqual(["dlg_visible"])
  })
})

describe("get/release delegation", () => {
  it("returns inspect content without claim secrets", async () => {
    const row = makeDelegation({
      claimTokenHash: "secret",
      claimIdempotencyKey: "secret-key",
      claimExpiresAt: new Date("2026-07-10T12:15:00Z"),
    })
    const handlers = makeHandlers({
      delegationService: { getById: mock(async () => row) },
      streamService: { tryAccess: mock(async () => ({ id: "stream_1" }) as never) },
    })
    const { res, payloads } = createResponse()
    await handlers.getDelegation(makeRequest(), res)
    const data = (payloads[0] as any).data
    expect(data).toMatchObject({
      brief: row.brief,
      contextRefs: row.contextRefs,
      claimExpiresAt: "2026-07-10T12:15:00.000Z",
    })
    expect(data.claimTokenHash).toBeUndefined()
    expect(data.claimIdempotencyKey).toBeUndefined()
  })

  it("404s inspect for inaccessible user and bot keys without revealing existence", async () => {
    const getById = mock(async () => makeDelegation())
    const handlers = makeHandlers({
      delegationService: { getById },
      streamService: { tryAccess: mock(async () => null) },
      botChannelService: { isStreamActionableForBot: mock(async () => false) },
    })
    const { res } = createResponse()

    for (const req of [makeRequest(), makeRequest({ userKey: false, botKey: true })]) {
      await expect(handlers.getDelegation(req, res)).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" })
    }
  })
})

describe("claimDelegation", () => {
  it("404s (hiding existence) when the user cannot access the delegation's stream", async () => {
    const handlers = makeHandlers({
      delegationService: { getById: mock(async () => makeDelegation()) },
      streamService: { tryAccess: mock(async () => null) },
    })
    const { res } = createResponse()
    await expect(handlers.claimDelegation(makeRequest({ body: { claimedByLabel: "Rig" } }), res)).rejects.toMatchObject(
      { status: 404 }
    )
  })

  it("should 404 a claim by a reads-as-owner bot when it can only read the stream", async () => {
    const claim = mock(async () => makeDelegation())
    const handlers = makeHandlers({
      delegationService: { getById: mock(async () => makeDelegation()), claim } as unknown as DelegationService,
      botChannelService: {
        isStreamAccessibleForBot: mock(async () => true),
        isStreamActionableForBot: mock(async () => false),
      },
    })
    const { res } = createResponse()

    const refusal = await handlers
      .claimDelegation(makeRequest({ userKey: false, botKey: true, body: { claimedByLabel: "Rig" } }), res)
      .catch((error: { status?: number; code?: string }) => ({ status: error.status, code: error.code }))

    expect({ refusal, claims: claim.mock.calls.length }).toEqual({
      refusal: { status: 404, code: "NOT_FOUND" },
      claims: 0,
    })
  })

  it("returns the executor's working set: brief, contextRefs, and the cleartext claim token once", async () => {
    const claimed = makeDelegation({
      status: DelegationStatuses.CLAIMED,
      claimedByLabel: "Rig",
      claimExpiresAt: new Date("2026-07-10T12:15:00.000Z"),
    })
    const handlers = makeHandlers({
      delegationService: {
        getById: mock(async () => makeDelegation()),
        claim: mock(async () => ({ ok: true as const, delegation: claimed, claimToken: "token-cleartext" })),
      },
      streamService: { tryAccess: mock(async () => ({ id: "stream_1" }) as never) },
    })
    const { res, payloads } = createResponse()

    await handlers.claimDelegation(makeRequest({ body: { claimedByLabel: "Rig" } }), res)

    expect((payloads[0] as { data: object }).data).toMatchObject({
      id: "dlg_1",
      status: DelegationStatuses.CLAIMED,
      brief: "Do the thing. Done when tests pass.",
      contextRefs: ["memo:memo_1"],
      claimToken: "token-cleartext",
      claimExpiresAt: "2026-07-10T12:15:00.000Z",
    })
  })
})

describe("heartbeat / status / fail — token-guarded transitions", () => {
  it("404s every claim-authenticated op once stream access is revoked (heartbeats stop renewing)", async () => {
    const heartbeat = mock(async () => new Date())
    const handlers = makeHandlers({
      delegationService: { getById: mock(async () => makeDelegation()), heartbeat },
      streamService: { tryAccess: mock(async () => null) },
    })
    const { res } = createResponse()

    await expect(handlers.heartbeatDelegation(makeRequest({ token: "tok" }), res)).rejects.toMatchObject({
      status: 404,
    })
    expect(heartbeat).not.toHaveBeenCalled()
  })
})

describe("completeDelegation", () => {
  function transactionalHandlers(overrides: {
    completeInTransaction?: DelegationService["completeInTransaction"]
    createMessageInTransaction?: EventService["createMessageInTransaction"]
    findClaimedForUpdate?: DelegationService["findClaimedForUpdate"]
    findCreatedEventId?: DelegationService["findCreatedEventId"]
    isE2e?: boolean
  }) {
    spyOn(db, "withTransaction").mockImplementation(async (_pool, fn) => fn({} as PoolClient))
    spyOn(streams, "assertStreamWritable").mockResolvedValue({} as never)
    spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(overrides.isE2e ?? false)
    const createMessageInTransaction =
      overrides.createMessageInTransaction ??
      (mock(async () => ({ message: { id: "msg_result" } })) as unknown as EventService["createMessageInTransaction"])
    const completeInTransaction =
      overrides.completeInTransaction ??
      (mock(async () =>
        makeDelegation({ status: DelegationStatuses.COMPLETED, resultMessageId: "msg_result" })
      ) as DelegationService["completeInTransaction"])
    const findClaimedForUpdate =
      overrides.findClaimedForUpdate ??
      (mock(async () =>
        makeDelegation({ status: DelegationStatuses.CLAIMED })
      ) as DelegationService["findClaimedForUpdate"])
    // The `delegation:created` card event the result thread anchors on. Legacy
    // delegations (predating the anchor substrate) return their existing event
    // id here just the same — the completion path never depends on when it was
    // created, only that the card exists to hang the thread under.
    const findCreatedEventId =
      overrides.findCreatedEventId ?? (mock(async () => "event_created") as DelegationService["findCreatedEventId"])
    const createThreadOn = mock(
      async () => ({ id: "stream_thread" }) as never
    ) as unknown as StreamService["createThreadOn"]
    const createThreadForPrincipalOn = (async (client: unknown, _principal: unknown, params: unknown) =>
      (createThreadOn as unknown as (client: unknown, params: unknown) => Promise<unknown>)(
        client,
        params
      )) as StreamService["createThreadForPrincipalOn"]
    const createMessageForPrincipalInTransaction = (async (client: unknown, _principal: unknown, params: unknown) =>
      (createMessageInTransaction as unknown as (client: unknown, params: unknown) => Promise<unknown>)(
        client,
        params
      )) as EventService["createMessageForPrincipalInTransaction"]
    return {
      handlers: makeHandlers({
        delegationService: {
          getById: mock(async () => makeDelegation()),
          completeInTransaction,
          findClaimedForUpdate,
          findCreatedEventId,
        },
        streamService: {
          tryAccess: mock(async () => ({ id: "stream_1" }) as never),
          createThreadOn,
          createThreadForPrincipalOn,
        },
        botChannelService: { isStreamActionableForBot: mock(async () => true) },
        eventService: { createMessageInTransaction, createMessageForPrincipalInTransaction },
      }),
      createMessageInTransaction,
      completeInTransaction,
      findClaimedForUpdate,
      findCreatedEventId,
      createThreadOn,
    }
  }

  it("anchors the result thread on the delegation card and posts the result inside it — no synthetic anchor message", async () => {
    const { handlers, createMessageInTransaction, completeInTransaction, createThreadOn } = transactionalHandlers({})
    const { res, payloads } = createResponse()

    await handlers.completeDelegation(
      makeRequest({ token: "tok", body: { resultMarkdown: "All done.", metadata: { "github.pr": "https://x/1" } } }),
      res
    )

    // The thread hangs under the delegation's own card event, created by the
    // completing identity.
    expect((createThreadOn as ReturnType<typeof mock>).mock.calls[0][1]).toMatchObject({
      parentStreamId: "stream_1",
      parentAnchorId: "event_created",
      createdBy: "usr_1",
      createdByType: "user",
    })
    // Exactly one message is posted — the result, inside the thread — carrying
    // the metadata. No synthetic anchor message lands in the host stream (INV-23).
    const messageCalls = (createMessageInTransaction as ReturnType<typeof mock>).mock.calls
    expect(messageCalls.length).toBe(1)
    expect(messageCalls[0][1]).toMatchObject({
      streamId: "stream_thread",
      authorId: "usr_1",
      authorType: AuthorTypes.USER,
      contentMarkdown: "All done.",
      clientMessageId: "delegation:dlg_1:result",
      sentVia: "api_key:uak_1",
      metadata: { "github.pr": "https://x/1" },
    })
    expect(messageCalls.some((call) => (call[1] as { streamId: string }).streamId === "stream_1")).toBe(false)
    // The card points at the result message and its thread (zero-fetch card).
    expect((completeInTransaction as ReturnType<typeof mock>).mock.calls[0][1]).toMatchObject({
      claimToken: "tok",
      resultMessageId: "msg_result",
      threadStreamId: "stream_thread",
    })
    expect((payloads[0] as { data: { resultMessageId?: string; resultThreadId?: string } }).data).toMatchObject({
      resultMessageId: "msg_result",
      resultThreadId: "stream_thread",
    })
  })

  it("404s (rolling the message back with the transaction) when the claim CAS matches nothing", async () => {
    const { handlers } = transactionalHandlers({
      completeInTransaction: mock(async () => null) as DelegationService["completeInTransaction"],
    })
    const { res } = createResponse()
    await expect(
      handlers.completeDelegation(makeRequest({ token: "tok", body: { resultMarkdown: "All done." } }), res)
    ).rejects.toMatchObject({ status: 404 })
  })

  it("400s a plaintext result into an E2E stream before any insert", async () => {
    const { handlers } = transactionalHandlers({ isE2e: true })
    const { res } = createResponse()
    await expect(
      handlers.completeDelegation(makeRequest({ token: "tok", body: { resultMarkdown: "All done." } }), res)
    ).rejects.toMatchObject({ status: 400, code: "E2E_STREAM_PLAINTEXT_UNSUPPORTED" })
  })

  it("404s (existence-hiding) a completion whose stream access was revoked between claim and complete", async () => {
    spyOn(db, "withTransaction").mockImplementation(async (_pool, fn) => fn({} as PoolClient))
    const handlers = makeHandlers({
      delegationService: { getById: mock(async () => makeDelegation({ status: DelegationStatuses.RUNNING })) },
      streamService: { tryAccess: mock(async () => null) },
    })
    const { res } = createResponse()
    await expect(
      handlers.completeDelegation(makeRequest({ token: "tok", body: { resultMarkdown: "All done." } }), res)
    ).rejects.toMatchObject({ status: 404 })
  })

  it("answers a retried completion idempotently instead of a false 404", async () => {
    const committed = makeDelegation({
      status: DelegationStatuses.COMPLETED,
      resultMessageId: "msg_result",
      claimTokenHash: hashCallbackToken("tok"),
    })
    const completeInTransaction = mock(async () => null)
    spyOn(MessageRepository, "findById").mockResolvedValue({ id: "msg_result", streamId: "stream_thread" } as never)
    const handlers = makeHandlers({
      delegationService: { getById: mock(async () => committed), completeInTransaction },
      streamService: { tryAccess: mock(async () => ({ id: "stream_1" }) as never) },
    })
    const { res, payloads } = createResponse()

    await handlers.completeDelegation(makeRequest({ token: "tok", body: { resultMarkdown: "All done." } }), res)

    expect(completeInTransaction).not.toHaveBeenCalled()
    expect(
      (payloads[0] as { data: { status: string; resultMessageId?: string; resultThreadId?: string } }).data
    ).toMatchObject({
      status: DelegationStatuses.COMPLETED,
      resultMessageId: "msg_result",
      resultThreadId: "stream_thread",
    })
  })

  it("still 404s a retry bearing the wrong token", async () => {
    spyOn(streams, "assertStreamWritable").mockResolvedValue({} as never)
    spyOn(db, "withTransaction").mockImplementation(async (_pool, fn) => fn({} as PoolClient))
    spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(false)
    const committed = makeDelegation({
      status: DelegationStatuses.COMPLETED,
      claimTokenHash: hashCallbackToken("the-real-token"),
    })
    const handlers = makeHandlers({
      delegationService: {
        getById: mock(async () => committed),
        completeInTransaction: mock(async () => null),
        findClaimedForUpdate: mock(async () => null),
      },
      eventService: { createMessageInTransaction: mock(async () => ({ message: { id: "msg_x" } })) as never },
      streamService: { tryAccess: mock(async () => ({ id: "stream_1" }) as never) },
    })
    const { res } = createResponse()
    await expect(
      handlers.completeDelegation(makeRequest({ token: "wrong-token", body: { resultMarkdown: "x" } }), res)
    ).rejects.toMatchObject({ status: 404 })
  })
})

describe("requestDelegationAccess", () => {
  it("400s a user key — its access follows the user, not a bot grant", async () => {
    const handlers = makeHandlers({})
    const { res } = createResponse()
    await expect(handlers.requestDelegationAccess(makeRequest(), res)).rejects.toMatchObject({
      status: 400,
      code: "USER_KEY_CANNOT_REQUEST_ACCESS",
    })
  })
})
