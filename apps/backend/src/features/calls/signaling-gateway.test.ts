import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Server } from "socket.io"
import { registerCallGateway } from "./signaling-gateway"
import { HttpError } from "../../lib/errors"
import * as workspacesModule from "../workspaces"
import * as accessModule from "./access"

function fakeSocket(workosUserId = "workos_1") {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const joined = new Set<string>()
  const left = new Set<string>()
  return {
    data: { workosUserId },
    on(event: string, cb: (...args: unknown[]) => unknown) {
      handlers.set(event, cb)
    },
    join: mock(async (room: string) => {
      joined.add(room)
    }),
    leave: mock(async (room: string) => {
      left.add(room)
    }),
    joined,
    left,
    trigger(event: string, ...args: unknown[]) {
      return handlers.get(event)?.(...args)
    },
  }
}

function setup(overrides?: {
  callService?: Record<string, unknown>
  cloudflareEnabled?: boolean
  user?: unknown
  callAccess?: unknown
}) {
  const emit = mock(() => {})
  const to = mock(() => ({ emit }))
  let connectionHandler: ((socket: unknown) => void) | undefined
  const namespace = {
    use: mock(() => {}),
    to,
    on: (event: string, cb: (socket: unknown) => void) => {
      if (event === "connection") connectionHandler = cb
    },
  }
  const io = { of: mock(() => namespace) } as unknown as Server

  spyOn(workspacesModule.UserRepository, "findByWorkosUserIdInWorkspace").mockResolvedValue(
    (overrides?.user === undefined ? { id: "usr_1" } : overrides.user) as never
  )

  // The renew path re-checks host-stream access (S2); grant it by default so the
  // renew tests exercise the lease fence, and let a test null it to prove revocation.
  const checkCallAccess = spyOn(accessModule, "checkCallAccess").mockResolvedValue(
    (overrides?.callAccess === undefined ? { call: { id: "call_1" } } : overrides.callAccess) as never
  )

  const callService = {
    joinCall: mock(async () => ({
      call: { id: "call_1" },
      participant: { id: "callp_1" },
      endpoint: { id: "callep_1", epoch: 2, connectionSeq: 4 },
    })),
    leaveCall: mock(async () => ({ call: { id: "call_1" } })),
    getRosterSnapshot: mock(async () => ({ rosterVersion: 7, roster: [{ userId: "usr_1" }] })),
    setEndpointMediaState: mock(async () => ({
      rosterVersion: 8,
      roster: [{ userId: "usr_1", mediaState: { muted: true } }],
    })),
    renewEndpointLease: mock(async () => ({ leaseExpiresAt: new Date("2026-07-19T12:00:45.000Z") })),
    markEndpointReconnecting: mock(async () => ({ id: "callep_1", status: "reconnecting" })),
    validateP2pSignal: mock(async () => {}),
    setP2pPublications: mock(async () => ({
      rosterVersion: 9,
      roster: [],
      mediaTransport: "p2p",
      transportGeneration: 1,
    })),
    ...overrides?.callService,
  }

  registerCallGateway(io, {
    authService: {} as never,
    sessionCookies: {} as never,
    callService: callService as never,
    pool: {} as never,
    cloudflareEnabled: overrides?.cloudflareEnabled ?? true,
  })

  const socket = fakeSocket()
  connectionHandler!(socket)

  return { socket, callService, checkCallAccess, emit, to, namespace }
}

const JOIN = { workspaceId: "ws_1", callId: "call_1", mediaIncarnation: "inc_1" }

describe("registerCallGateway call:join", () => {
  afterEach(() => mock.restore())

  it("joins the call + endpoint rooms and acks the endpoint id, epoch, versioned roster, and lease ttl", async () => {
    const { socket, callService } = setup()
    const ack = mock(() => {})

    await socket.trigger("call:join", JOIN, ack)

    expect(callService.joinCall).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws_1", callId: "call_1", userId: "usr_1", mediaIncarnation: "inc_1" })
    )
    expect(socket.joined.has("call:call_1")).toBe(true)
    expect(socket.joined.has("call:call_1:ep:callep_1")).toBe(true)
    const arg = (ack as ReturnType<typeof mock>).mock.calls[0][0] as { ok: boolean; data: Record<string, unknown> }
    expect(arg.ok).toBe(true)
    expect(arg.data).toMatchObject({ endpointId: "callep_1", epoch: 2, rosterVersion: 7, leaseTtlMs: 45_000 })
  })

  it("tells a displaced device its endpoint was taken over, addressed to that endpoint's room", async () => {
    const { socket, to, emit } = setup({
      callService: {
        joinCall: mock(async () => ({
          call: { id: "call_1" },
          participant: { id: "callp_1" },
          endpoint: { id: "callep_new", epoch: 5, connectionSeq: 0 },
          supersededEndpointId: "callep_old",
        })),
      },
    })

    await socket.trigger(
      "call:join",
      { ...JOIN, takeover: true },
      mock(() => {})
    )

    expect(to).toHaveBeenCalledWith("call:call_1:ep:callep_old")
    expect(emit).toHaveBeenCalledWith("call:endpoint:closed", {
      callId: "call_1",
      endpointId: "callep_old",
      reason: "taken_over",
    })
  })

  it("should not emit call:endpoint:closed when the join rebinds the arriving device's endpoint", async () => {
    const { socket, emit } = setup({
      callService: {
        joinCall: mock(async () => ({
          call: { id: "call_1" },
          participant: { id: "callp_1" },
          endpoint: { id: "callep_1", epoch: 2, connectionSeq: 4 },
          supersededEndpointId: null,
        })),
      },
    })

    await socket.trigger(
      "call:join",
      JOIN,
      mock(() => {})
    )

    expect(emit.mock.calls.map(([event]) => event).filter((event) => event === "call:endpoint:closed")).toEqual([])
  })

  it("rejects a removed participant with the service's HttpError code", async () => {
    const { socket } = setup({
      callService: {
        joinCall: mock(async () => {
          throw new HttpError("removed", { status: 403, code: "CALL_PARTICIPANT_REMOVED" })
        }),
      },
    })
    const ack = mock(() => {})
    await socket.trigger("call:join", JOIN, ack)
    expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: "CALL_PARTICIPANT_REMOVED" }))
  })

  it("leaves the prior call's rooms when a bound socket rejoins (no stale fan-in on rebind)", async () => {
    let joinCount = 0
    const { socket } = setup({
      callService: {
        joinCall: mock(async () => {
          joinCount += 1
          return joinCount === 1
            ? {
                call: { id: "call_1" },
                participant: { id: "callp_1" },
                endpoint: { id: "callep_1", epoch: 2, connectionSeq: 4 },
              }
            : {
                call: { id: "call_2" },
                participant: { id: "callp_2" },
                endpoint: { id: "callep_2", epoch: 1, connectionSeq: 1 },
              }
        }),
      },
    })

    await socket.trigger(
      "call:join",
      JOIN,
      mock(() => {})
    )
    await socket.trigger(
      "call:join",
      { workspaceId: "ws_1", callId: "call_2", mediaIncarnation: "inc_2" },
      mock(() => {})
    )

    // The prior call's rooms are left so its roster fan-out no longer reaches this socket.
    expect(socket.left.has("call:call_1")).toBe(true)
    expect(socket.left.has("call:call_1:ep:callep_1")).toBe(true)
    expect(socket.joined.has("call:call_2")).toBe(true)
    expect(socket.joined.has("call:call_2:ep:callep_2")).toBe(true)
  })

  it("leaves the prior call's domain state (endpoint/participant) when a bound socket rejoins (S8)", async () => {
    let joinCount = 0
    const leaveCall = mock(async () => ({ call: { id: "call_1" } }))
    const { socket } = setup({
      callService: {
        leaveCall,
        joinCall: mock(async () => {
          joinCount += 1
          return joinCount === 1
            ? {
                call: { id: "call_1" },
                participant: { id: "callp_1" },
                endpoint: { id: "callep_1", epoch: 2, connectionSeq: 4 },
              }
            : {
                call: { id: "call_2" },
                participant: { id: "callp_2" },
                endpoint: { id: "callep_2", epoch: 1, connectionSeq: 1 },
              }
        }),
      },
    })

    await socket.trigger(
      "call:join",
      JOIN,
      mock(() => {})
    )
    await socket.trigger(
      "call:join",
      { workspaceId: "ws_1", callId: "call_2", mediaIncarnation: "inc_2" },
      mock(() => {})
    )

    // The old endpoint is torn down in the domain (not left live until lease reap).
    expect(leaveCall).toHaveBeenCalledWith(
      expect.objectContaining({ callId: "call_1", endpointId: "callep_1", userId: "usr_1" })
    )
  })
})

describe("registerCallGateway P2P signaling", () => {
  afterEach(() => mock.restore())

  it("should derive the sender from the current socket binding and address the live recipient endpoint", async () => {
    const { socket, callService, to, emit } = setup()
    await socket.trigger(
      "call:join",
      { ...JOIN, transportCapability: "p2p-v1" },
      mock(() => {})
    )
    const ack = mock(() => {})
    await socket.trigger(
      "call:p2p:signal",
      {
        callId: "call_1",
        recipientEndpointId: "callep_2",
        recipientEpoch: 3,
        recipientMediaIncarnation: "inc_2",
        generation: 1,
        negotiationId: "neg_1",
        kind: "description",
        description: { type: "offer", sdp: "offer" },
      },
      ack
    )

    expect(callService.validateP2pSignal).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      callId: "call_1",
      userId: "usr_1",
      senderEndpointId: "callep_1",
      senderEpoch: 2,
      senderIncarnation: "inc_1",
      senderConnectionSeq: 4,
      recipientEndpointId: "callep_2",
      recipientEpoch: 3,
      recipientMediaIncarnation: "inc_2",
      generation: 1,
    })
    expect(to).toHaveBeenCalledWith("call:call_1:ep:callep_2:inc:inc_2")
    expect(emit).toHaveBeenCalledWith(
      "call:p2p:signal",
      expect.objectContaining({ senderEndpointId: "callep_1", senderEpoch: 2, senderMediaIncarnation: "inc_1" })
    )
    expect(ack).toHaveBeenCalledWith({ ok: true })
  })

  it("should not forward a stale or cross-call signal rejected by the service", async () => {
    const validateP2pSignal = mock(async () => {
      throw new HttpError("stale", { status: 409, code: "CALL_STALE_ENDPOINT" })
    })
    const { socket, emit } = setup({ callService: { validateP2pSignal } })
    await socket.trigger(
      "call:join",
      JOIN,
      mock(() => {})
    )
    const ack = mock(() => {})
    await socket.trigger(
      "call:p2p:signal",
      {
        callId: "call_1",
        recipientEndpointId: "callep_other",
        recipientEpoch: 1,
        recipientMediaIncarnation: "inc_other",
        generation: 1,
        negotiationId: "neg_1",
        kind: "end-of-candidates",
      },
      ack
    )

    expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: "CALL_STALE_ENDPOINT" }))
    expect(emit).not.toHaveBeenCalledWith("call:p2p:signal", expect.anything())
  })
})

describe("registerCallGateway call:state", () => {
  afterEach(() => mock.restore())

  it("bumps the roster version and fans call:roster to the call room", async () => {
    const { socket, callService, to, emit } = setup()
    await socket.trigger(
      "call:join",
      JOIN,
      mock(() => {})
    )

    const ack = mock(() => {})
    await socket.trigger("call:state", { muted: true }, ack)

    expect(callService.setEndpointMediaState).toHaveBeenCalledWith(
      expect.objectContaining({ endpointId: "callep_1", mediaIncarnation: "inc_1", mediaState: { muted: true } })
    )
    expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: true, data: { rosterVersion: 8 } }))
    expect(to).toHaveBeenCalledWith("call:call_1")
    expect(emit).toHaveBeenLastCalledWith("call:roster", expect.objectContaining({ rosterVersion: 8 }))
  })
})

describe("registerCallGateway call:lease:renew", () => {
  afterEach(() => mock.restore())

  it("acks CALL_LEASE_SUPERSEDED and leaves the rooms when the fenced renew returns null", async () => {
    const { socket } = setup({ callService: { renewEndpointLease: mock(async () => null) } })
    await socket.trigger(
      "call:join",
      JOIN,
      mock(() => {})
    )

    const ack = mock(() => {})
    await socket.trigger("call:lease:renew", {}, ack)
    expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: "CALL_LEASE_SUPERSEDED" }))
    // A superseded socket must stop receiving roster fan-out (S2).
    expect(socket.left.has("call:call_1")).toBe(true)
    expect(socket.left.has("call:call_1:ep:callep_1")).toBe(true)
  })

  it("acks CALL_ACCESS_REVOKED and leaves the rooms when host-stream access is gone (S2)", async () => {
    const { socket, callService, checkCallAccess } = setup()
    await socket.trigger(
      "call:join",
      JOIN,
      mock(() => {})
    )
    // The user was kicked from the host stream after joining — access now null.
    checkCallAccess.mockResolvedValue(null as never)

    const ack = mock(() => {})
    await socket.trigger("call:lease:renew", {}, ack)

    expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: "CALL_ACCESS_REVOKED" }))
    expect(callService.renewEndpointLease).not.toHaveBeenCalled()
    expect(socket.left.has("call:call_1")).toBe(true)
    expect(socket.left.has("call:call_1:ep:callep_1")).toBe(true)
  })
})

describe("registerCallGateway disconnect", () => {
  afterEach(() => mock.restore())

  it("demotes the endpoint to reconnecting (not closed) fenced on the bound epoch", async () => {
    const { socket, callService } = setup()
    await socket.trigger(
      "call:join",
      JOIN,
      mock(() => {})
    )

    await socket.trigger("disconnect")
    await Promise.resolve()

    expect(callService.markEndpointReconnecting).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      endpointId: "callep_1",
      epoch: 2,
      connectionSeq: 4,
    })
    expect(callService.leaveCall).not.toHaveBeenCalled()
  })
})
