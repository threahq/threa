import { afterEach, describe, expect, it, vi } from "vitest"
import {
  claimShareHandoffDrain,
  __resetShareHandoffStoreForTesting,
  acknowledgeShareHandoffBatch,
  consumeShareHandoff,
  consumePlaintextShareHandoff,
  peekShareHandoff,
  peekPlaintextShareHandoff,
  peekShareHandoffBatch,
  queueShareHandoff,
  queuePlaintextShareHandoff,
  queueContentHandoff,
  subscribeShareHandoff,
  subscribeShareHandoffOpener,
} from "./composer-handoff-store"

const sampleAttrs = {
  messageId: "msg_1",
  streamId: "stream_src",
  authorName: "Alice",
  authorId: "usr_1",
  actorType: "user",
  version: 3,
  range: null,
}

afterEach(() => {
  __resetShareHandoffStoreForTesting()
  vi.useRealTimers()
})

describe("share handoff store", () => {
  it("returns the queued attrs and clears the entry on consume", () => {
    queueShareHandoff("ws_1", "stream_a", sampleAttrs)
    expect(consumeShareHandoff("ws_1", "stream_a")).toEqual(sampleAttrs)
    expect(consumeShareHandoff("ws_1", "stream_a")).toBeNull()
  })

  it("snapshots mixed handoffs in FIFO order and acknowledges only that batch", () => {
    queuePlaintextShareHandoff("ws_1", "stream_a", "first", { ...sampleAttrs, messageId: "msg_plain" })
    queueShareHandoff("ws_1", "stream_a", { ...sampleAttrs, messageId: "msg_pointer" })

    const batch = peekShareHandoffBatch("ws_1", "stream_a")!
    expect(batch.handoffs).toEqual([
      { kind: "plaintext", markdown: "first", attrs: { ...sampleAttrs, messageId: "msg_plain" } },
      { kind: "pointer", attrs: { ...sampleAttrs, messageId: "msg_pointer" } },
    ])
    expect(peekPlaintextShareHandoff("ws_1", "stream_a")?.markdown).toBe("first")

    queueShareHandoff("ws_1", "stream_a", { ...sampleAttrs, messageId: "msg_later" })
    acknowledgeShareHandoffBatch("ws_1", "stream_a", batch)

    expect(consumePlaintextShareHandoff("ws_1", "stream_a")).toBeNull()
    expect(consumeShareHandoff("ws_1", "stream_a")?.messageId).toBe("msg_later")
  })

  it("evicts entries whose TTL has expired", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-04-23T12:00:00Z"))
    queueShareHandoff("ws_1", "stream_a", sampleAttrs)

    vi.setSystemTime(new Date("2026-04-23T12:10:00Z")) // 10 minutes later, past 5m TTL
    expect(consumeShareHandoff("ws_1", "stream_a")).toBeNull()
  })

  it("should open a resting composer only while no open composer listens for the target", () => {
    const open = vi.fn()
    subscribeShareHandoffOpener("ws_1", "board:reply:conv_1", open)

    queueContentHandoff("ws_1", "board:reply:conv_1", [{ type: "paragraph" }])
    expect(open).toHaveBeenCalledTimes(1)

    const listener = vi.fn()
    const unsubscribe = subscribeShareHandoff("ws_1", "board:reply:conv_1", listener)
    queueContentHandoff("ws_1", "board:reply:conv_1", [{ type: "paragraph" }])
    expect(listener).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)

    unsubscribe()
    queueContentHandoff("ws_1", "board:reply:conv_1", [{ type: "paragraph" }])
    expect(open).toHaveBeenCalledTimes(2)
  })

  it("should give a target's drain to one composer at a time", () => {
    const release = claimShareHandoffDrain("ws_1", "board:reply:conv_1")
    expect(release).not.toBeNull()
    expect(claimShareHandoffDrain("ws_1", "board:reply:conv_1")).toBeNull()

    release?.()
    expect(claimShareHandoffDrain("ws_1", "board:reply:conv_1")).not.toBeNull()
  })

  it("should keep a share queued for one workspace invisible to another when both target the same stream id", () => {
    const onB = vi.fn()
    subscribeShareHandoff("ws_b", "stream_1", onB)

    queueShareHandoff("ws_a", "stream_1", { ...sampleAttrs, messageId: "msg_a" })
    queuePlaintextShareHandoff("ws_a", "stream_1", "private to a", sampleAttrs)

    expect({
      pointerPeekB: peekShareHandoff("ws_b", "stream_1"),
      plaintextPeekB: peekPlaintextShareHandoff("ws_b", "stream_1"),
      batchPeekB: peekShareHandoffBatch("ws_b", "stream_1"),
      pointerConsumeB: consumeShareHandoff("ws_b", "stream_1"),
      plaintextConsumeB: consumePlaintextShareHandoff("ws_b", "stream_1"),
      listenerBCalls: onB.mock.calls.length,
    }).toEqual({
      pointerPeekB: null,
      plaintextPeekB: null,
      batchPeekB: null,
      pointerConsumeB: null,
      plaintextConsumeB: null,
      listenerBCalls: 0,
    })
    expect(peekShareHandoffBatch("ws_a", "stream_1")?.handoffs).toEqual([
      { kind: "pointer", attrs: { ...sampleAttrs, messageId: "msg_a" } },
      { kind: "plaintext", markdown: "private to a", attrs: sampleAttrs },
    ])
  })
})
