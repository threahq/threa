import { describe, it, expect, vi } from "vitest"
import type { Socket } from "socket.io-client"
import { SocketEventGate } from "./socket-event-gate"

type Handler = (...args: unknown[]) => void

class FakeSocket {
  private listeners = new Map<string, Set<Handler>>()

  on(event: string, handler: Handler) {
    const set = this.listeners.get(event) ?? new Set()
    set.add(handler)
    this.listeners.set(event, set)
    return this
  }

  off(event: string, handler: Handler) {
    this.listeners.get(event)?.delete(handler)
    return this
  }

  trigger(event: string, ...args: unknown[]) {
    for (const handler of this.listeners.get(event) ?? []) handler(...args)
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0
  }
}

function asSocket(fake: FakeSocket): Socket {
  return fake as unknown as Socket
}

const WS = "ws_1"

describe("SocketEventGate", () => {
  it("forwards live socket events to every registered handler when open", () => {
    const gate = new SocketEventGate(WS)
    const socket = new FakeSocket()
    const workspaceHandler = vi.fn()
    const streamHandler = vi.fn()
    gate.on("stream:member_added", workspaceHandler)
    gate.on("stream:member_added", streamHandler)
    gate.attach(asSocket(socket))

    const payload = { workspaceId: WS, syncId: "5" }
    socket.trigger("stream:member_added", payload)

    expect(workspaceHandler).toHaveBeenCalledWith(payload)
    expect(streamHandler).toHaveBeenCalledWith(payload)
  })

  it("reports applied syncIds for this workspace's live events once their handlers land", async () => {
    const applied: string[] = []
    const gate = new SocketEventGate(WS, { onApplied: (syncId) => applied.push(syncId) })
    const socket = new FakeSocket()
    const pendingWrites: Array<() => void> = []
    gate.on("message:created", () => new Promise<void>((resolve) => pendingWrites.push(resolve)))
    gate.attach(asSocket(socket))

    socket.trigger("message:created", { workspaceId: WS, syncId: "7" })
    socket.trigger("message:created", { workspaceId: "ws_other", syncId: "9" })
    socket.trigger("message:created", { workspaceId: WS })

    // The cursor advances only after the handler's write commits; reporting on
    // dispatch would let a crash between the two skip the entry on reload.
    expect(applied).toEqual([])
    for (const commit of pendingWrites) commit()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(applied).toEqual(["7"])
  })

  it("does not report a live event whose handler rejected", async () => {
    const applied: string[] = []
    const gate = new SocketEventGate(WS, { onApplied: (syncId) => applied.push(syncId) })
    const socket = new FakeSocket()
    gate.on("message:created", async () => {
      throw new Error("idb boom")
    })
    gate.attach(asSocket(socket))
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})

    socket.trigger("message:created", { workspaceId: WS, syncId: "7" })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(applied).toEqual([])
    expect(errorSpy).toHaveBeenCalledWith("Sync live handler failed", expect.anything())
    errorSpy.mockRestore()
  })

  it("buffers this workspace's syncId-bearing events while paused and passes others through", () => {
    const gate = new SocketEventGate(WS)
    const socket = new FakeSocket()
    const handler = vi.fn()
    gate.on("message:created", handler)
    gate.on("bot_runtime:presence", handler)
    gate.attach(asSocket(socket))

    gate.pause()
    socket.trigger("message:created", { workspaceId: WS, syncId: "5" })
    socket.trigger("bot_runtime:presence", { workspaceId: WS, botId: "bot_1" })
    socket.trigger("message:created", { workspaceId: "ws_other", syncId: "6" })

    // The syncId-bearing event for this workspace is absent: buffered.
    expect(handler.mock.calls).toEqual([
      [{ workspaceId: WS, botId: "bot_1" }],
      [{ workspaceId: "ws_other", syncId: "6" }],
    ])
  })

  it("splices buffered events in ascending syncId order, applying only those the predicate admits", async () => {
    const applied: string[] = []
    const gate = new SocketEventGate(WS, { onApplied: (syncId) => applied.push(syncId) })
    const socket = new FakeSocket()
    const seen: string[] = []
    gate.on("message:created", (payload: unknown) => {
      seen.push((payload as { syncId: string }).syncId)
    })
    gate.attach(asSocket(socket))

    gate.pause()
    socket.trigger("message:created", { workspaceId: WS, syncId: "12" })
    socket.trigger("message:created", { workspaceId: WS, syncId: "9" })
    socket.trigger("message:created", { workspaceId: WS, syncId: "11" })
    expect(seen).toEqual([])

    await gate.resume((_eventType, syncId) => syncId > 10n)

    expect(seen).toEqual(["11", "12"])
    expect(applied).toEqual(["11", "12"])

    // Gate is open again: live events apply immediately.
    socket.trigger("message:created", { workspaceId: WS, syncId: "13" })
    expect(seen).toEqual(["11", "12", "13"])
  })

  it("should stay paused and keep the rest buffered when a new pause lands mid-splice", async () => {
    const socket = new FakeSocket()
    const gate = new SocketEventGate(WS)
    gate.attach(asSocket(socket))
    const seen: string[] = []
    gate.on("message:created", (payload: unknown) => {
      const { syncId } = payload as { syncId: string }
      seen.push(syncId)
      if (syncId === "1") gate.pause()
    })

    gate.pause()
    socket.trigger("message:created", { workspaceId: WS, syncId: "1" })
    socket.trigger("message:created", { workspaceId: WS, syncId: "2" })
    socket.trigger("message:created", { workspaceId: WS, syncId: "3" })
    await gate.resume(() => true)
    socket.trigger("message:created", { workspaceId: WS, syncId: "4" })
    const afterInterruptedSplice = { seen: [...seen], paused: gate.isPaused(), buffered: gate.hasBuffered() }
    await gate.resume(() => true)

    expect({ afterInterruptedSplice, seen, paused: gate.isPaused() }).toEqual({
      afterInterruptedSplice: { seen: ["1"], paused: true, buffered: true },
      seen: ["1", "2", "3", "4"],
      paused: false,
    })
  })

  it("a live handler failure is logged and does not stall delivery", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const socket = new FakeSocket()
      const gate = new SocketEventGate(WS)
      gate.attach(asSocket(socket))
      const seen: string[] = []
      gate.on("message:created", async () => {
        throw new Error("boom")
      })
      gate.on("message:created", (payload: unknown) => {
        seen.push((payload as { syncId: string }).syncId)
      })

      socket.trigger("message:created", { workspaceId: WS, syncId: "7" })
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(seen).toEqual(["7"])
      expect(errorSpy).toHaveBeenCalledWith(
        "Sync live handler failed",
        expect.objectContaining({ eventType: "message:created" })
      )
    } finally {
      errorSpy.mockRestore()
    }
  })

  it("keeps a failed buffered event and later IDs paused until recovery", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const socket = new FakeSocket()
      const applied: string[] = []
      const onRecoveryRequired = vi.fn()
      let rejectFirst = true
      const gate = new SocketEventGate(WS, {
        onApplied: (syncId) => applied.push(syncId),
        onRecoveryRequired,
      })
      gate.attach(asSocket(socket))
      const seen: string[] = []
      gate.on("message:created", async (payload: unknown) => {
        if (rejectFirst && (payload as { syncId: string }).syncId === "1") throw new Error("boom")
      })
      gate.on("message:created", (payload: unknown) => {
        seen.push((payload as { syncId: string }).syncId)
      })

      gate.pause()
      socket.trigger("message:created", { workspaceId: WS, syncId: "2" })
      socket.trigger("message:created", { workspaceId: WS, syncId: "1" })
      await gate.resume(() => true)
      socket.trigger("message:created", { workspaceId: WS, syncId: "3" })
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect({ seen, applied, recoveryRequests: onRecoveryRequired.mock.calls.length }).toEqual({
        seen: ["1"],
        applied: [],
        recoveryRequests: 1,
      })

      rejectFirst = false
      await gate.resume(() => true)
      expect({ seen, applied }).toEqual({ seen: ["1", "1", "2", "3"], applied: ["1", "2", "3"] })
      expect(errorSpy).toHaveBeenCalledWith(
        "Sync buffered handler failed",
        expect.objectContaining({ eventType: "message:created", syncId: "1" })
      )
    } finally {
      errorSpy.mockRestore()
    }
  })

  it("does not acknowledge events beyond an overflowed gap before recovery", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const applied: string[] = []
      const gate = new SocketEventGate(WS, { bufferLimit: 1, onApplied: (syncId) => applied.push(syncId) })
      const socket = new FakeSocket()
      const handler = vi.fn()
      gate.on("message:created", handler)
      gate.attach(asSocket(socket))

      gate.pause()
      socket.trigger("message:created", { workspaceId: WS, syncId: "11" })
      socket.trigger("message:created", { workspaceId: WS, syncId: "13" })

      expect({ handlerCalls: handler.mock.calls, applied }).toEqual({ handlerCalls: [], applied: [] })
    } finally {
      warnSpy.mockRestore()
    }
  })

  it("dispose drops buffered events without applying them", async () => {
    const gate = new SocketEventGate(WS)
    const socket = new FakeSocket()
    const handler = vi.fn()
    gate.on("message:created", handler)
    gate.attach(asSocket(socket))

    gate.pause()
    socket.trigger("message:created", { workspaceId: WS, syncId: "5" })
    gate.dispose()
    await gate.resume(() => true)

    expect(handler).not.toHaveBeenCalled()
    expect(socket.listenerCount("message:created")).toBe(0)
  })
})
