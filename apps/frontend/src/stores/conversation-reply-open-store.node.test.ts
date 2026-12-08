import { afterEach, describe, expect, it, vi } from "vitest"
import {
  consumeConversationReplyOpen,
  requestConversationReplyOpen,
  resetConversationReplyOpenStoreCache,
  subscribeConversationReplyOpen,
} from "./conversation-reply-open-store"

afterEach(() => {
  resetConversationReplyOpenStoreCache()
  vi.useRealTimers()
})

describe("conversation reply-open store", () => {
  it("returns true once and clears the entry on consume", () => {
    requestConversationReplyOpen("ws_1", "conv_a")
    expect(consumeConversationReplyOpen("ws_1", "conv_a")).toBe(true)
    expect(consumeConversationReplyOpen("ws_1", "conv_a")).toBe(false)
  })

  it("should keep a request invisible to another workspace when both hold the same conversation id", () => {
    const onB = vi.fn()
    subscribeConversationReplyOpen("ws_b", "conv_shared", onB)

    requestConversationReplyOpen("ws_a", "conv_shared")

    expect({
      consumedByB: consumeConversationReplyOpen("ws_b", "conv_shared"),
      listenerBCalls: onB.mock.calls.length,
      consumedByA: consumeConversationReplyOpen("ws_a", "conv_shared"),
    }).toEqual({ consumedByB: false, listenerBCalls: 0, consumedByA: true })
  })
})
