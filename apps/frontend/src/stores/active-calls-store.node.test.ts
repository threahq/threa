import { describe, expect, it, beforeEach } from "vitest"
import type { ActiveCall } from "@threahq/types"
import {
  seedActiveCalls,
  upsertActiveCall,
  updateCallParticipants,
  getActiveCall,
  resetActiveCallsStore,
} from "./active-calls-store"

function call(overrides: Partial<ActiveCall> = {}): ActiveCall {
  return {
    callId: "call_1",
    streamId: "stream_1",
    rootStreamId: "stream_1",
    mode: "video",
    participantCount: 1,
    ...overrides,
  }
}

beforeEach(() => resetActiveCallsStore())

describe("active-calls-store", () => {
  it("re-seed REPLACES the set, dropping a call whose end signal was missed (INV-53)", () => {
    seedActiveCalls("ws_1", [call({ callId: "call_1" }), call({ callId: "call_2" })])
    seedActiveCalls("ws_1", [call({ callId: "call_2" })])
    expect(getActiveCall("ws_1", "call_1")).toBeNull()
    expect(getActiveCall("ws_1", "call_2")).not.toBeNull()
  })

  it("participants_changed for an unknown call is a no-op — never fabricates a live entry", () => {
    updateCallParticipants("ws_1", {
      callId: "call_ghost",
      streamId: "stream_1",
      participantCount: 2,
      participantUserIds: ["usr_a", "usr_b"],
    })
    expect(getActiveCall("ws_1", "call_ghost")).toBeNull()
  })

  it("count-0 reads as not-live (no Join for a dead call) but keeps the entry so a grace rejoin revives it", () => {
    upsertActiveCall("ws_1", call({ participantCount: 2 }))
    updateCallParticipants("ws_1", {
      callId: "call_1",
      streamId: "stream_1",
      participantCount: 0,
      participantUserIds: [],
    })
    expect(getActiveCall("ws_1", "call_1")).toBeNull()

    updateCallParticipants("ws_1", {
      callId: "call_1",
      streamId: "stream_1",
      participantCount: 1,
      participantUserIds: ["usr_a"],
    })
    expect(getActiveCall("ws_1", "call_1")?.participantCount).toBe(1)
    expect(getActiveCall("ws_1", "call_1")?.participantUserIds).toEqual(["usr_a"])
  })

  it("re-seed preserves a known roster the workspace seed does not carry", () => {
    upsertActiveCall("ws_1", call({ participantCount: 1 }))
    updateCallParticipants("ws_1", {
      callId: "call_1",
      streamId: "stream_1",
      participantCount: 2,
      participantUserIds: ["usr_a", "usr_b"],
    })
    seedActiveCalls("ws_1", [call({ participantCount: 2 })])
    expect(getActiveCall("ws_1", "call_1")?.participantUserIds).toEqual(["usr_a", "usr_b"])
  })
})
