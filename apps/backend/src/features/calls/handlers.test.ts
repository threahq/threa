import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Request, Response } from "express"
import type { Server } from "socket.io"
import type { Pool } from "pg"
import { createCallHandlers } from "./handlers"
import * as accessModule from "./access"

function fakeRes() {
  const res: Partial<Response> = {}
  res.status = mock(() => res as Response)
  res.json = mock(() => res as Response)
  res.send = mock(() => res as Response)
  return res as Response
}

function fakeReq(overrides: Partial<Request> = {}): Request {
  return {
    user: { id: "usr_1" },
    workspaceId: "ws_1",
    params: {},
    body: {},
    query: {},
    ...overrides,
  } as unknown as Request
}

function makeHandlers(opts: {
  cloudflareEnabled?: boolean
  callsP2pEnabled?: boolean
  callService?: Record<string, unknown>
}) {
  const featureFlagService = {
    getWorkspaceFlag: mock(async (_workspaceId: string, flag: string) =>
      flag === "callsP2p" && opts.callsP2pEnabled ? "on" : "off"
    ),
  }
  return createCallHandlers({
    pool: {} as Pool,
    io: {} as Server,
    callService: (opts.callService ?? {}) as never,
    featureFlagService: featureFlagService as never,
    cloudflareEnabled: opts.cloudflareEnabled ?? true,
  })
}

describe("createCallHandlers.start — gating", () => {
  afterEach(() => mock.restore())

  it("503 CALLS_UNAVAILABLE when the CF media plane is unconfigured", async () => {
    const handlers = makeHandlers({ cloudflareEnabled: false })
    const promise = handlers.start(fakeReq({ body: { streamId: "stream_1", mode: "video" } }), fakeRes())
    await expect(promise).rejects.toMatchObject({ status: 503, code: "CALLS_UNAVAILABLE" })
  })

  it("starts the call and returns the roster snapshot", async () => {
    const startCall = mock(async (_p: unknown) => ({
      call: { id: "call_1" },
      created: true,
      participant: { id: "callp_1" },
      endpoint: { id: "callep_1" },
    }))
    const getRosterSnapshot = mock(async () => ({ rosterVersion: 1, roster: [{ userId: "usr_1" }] }))
    const handlers = makeHandlers({ callService: { startCall, getRosterSnapshot } })
    const res = fakeRes()

    await handlers.start(fakeReq({ body: { streamId: "stream_1", mode: "video", mediaIncarnation: "inc_1" } }), res)

    expect(startCall.mock.calls[0][0]).toMatchObject({
      workspaceId: "ws_1",
      userId: "usr_1",
      streamId: "stream_1",
      mode: "video",
      mediaIncarnation: "inc_1",
    })
    expect(res.status).toHaveBeenCalledWith(201)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ call: { id: "call_1" }, rosterVersion: 1, roster: [{ userId: "usr_1" }] })
    )
  })
})

describe("createCallHandlers.bootstrap", () => {
  afterEach(() => mock.restore())

  it("404 CALL_NOT_FOUND when checkCallAccess denies", async () => {
    spyOn(accessModule, "checkCallAccess").mockResolvedValue(null)
    const handlers = makeHandlers({ callService: { getRosterSnapshot: mock(async () => ({})) } })
    const promise = handlers.bootstrap(fakeReq({ params: { callId: "call_1" } }), fakeRes())
    await expect(promise).rejects.toMatchObject({ status: 404, code: "CALL_NOT_FOUND" })
  })
})

describe("createCallHandlers.turnCredentials", () => {
  it("should reject credential issuance when P2P enrollment is disabled", async () => {
    const issueTurnCredentials = mock(async () => ({}))
    const handlers = makeHandlers({ callService: { issueTurnCredentials }, callsP2pEnabled: false })
    await expect(
      handlers.turnCredentials(
        fakeReq({ params: { callId: "call_1", endpointId: "ep_1" }, body: { mediaIncarnation: "inc_1" } }),
        fakeRes()
      )
    ).rejects.toMatchObject({ status: 404, code: "CALL_P2P_UNAVAILABLE" })
    expect(issueTurnCredentials).not.toHaveBeenCalled()
  })
})

describe("createCallHandlers.createCfSession", () => {
  afterEach(() => mock.restore())
})
