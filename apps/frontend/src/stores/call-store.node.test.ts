import { describe, it, expect, beforeEach } from "vitest"
import {
  getCallState,
  setCallSession,
  setCallPhase,
  registerCallHangup,
  resetCallStoreCache,
  clearCallState,
} from "./call-store"

describe("call-store", () => {
  beforeEach(() => clearCallState())

  it("reset performs the ordered hangup BEFORE dropping state", () => {
    const order: string[] = []
    setCallSession({ callId: "call_1", workspaceId: "ws_1", streamId: "stream_1", mode: "audio_only" })
    const unregister = registerCallHangup(() => {
      // The hangup runs while state is still live (call not yet cleared).
      order.push(`hangup:${getCallState().callId ?? "cleared"}`)
    })

    resetCallStoreCache()

    expect(order).toEqual(["hangup:call_1"])
    expect(getCallState().phase).toBe("idle")
    expect(getCallState().callId).toBeNull()
    unregister()
  })

  it("connectedAt: stamped once on connect, preserved across reconnects, cleared on teardown", () => {
    setCallSession({ callId: "call_1", workspaceId: "ws_1", streamId: "stream_1", mode: "video" })
    expect(getCallState().connectedAt).toBeNull()

    setCallPhase("connected")
    const stamped = getCallState().connectedAt
    expect(typeof stamped).toBe("number")

    // A reconnect blip must not reset the clock.
    setCallPhase("reconnecting")
    setCallPhase("connected")
    expect(getCallState().connectedAt).toBe(stamped)

    resetCallStoreCache()
    expect(getCallState().connectedAt).toBeNull()
  })
})
