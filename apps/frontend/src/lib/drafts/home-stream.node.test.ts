import { describe, it, expect } from "vitest"
import {
  isDraftInHostPile,
  resolveDraftConversation,
  resolveDraftHomeStream,
  type DraftPileContext,
} from "./home-stream"
import { asideDraftScope, newAsideDraftScope, parseAsideDraftScope } from "./aside-scope"

const context: DraftPileContext = {
  streamById: new Map([
    ["stream_s", { rootStreamId: null }],
    ["stream_t", { rootStreamId: "stream_s" }],
    ["stream_tc", { rootStreamId: "stream_s", parentAnchorId: "msg_c" }],
    ["stream_other", { rootStreamId: null }],
  ]),
  boardPostByConversationId: new Map([
    ["conv_s", { conversation: { streamId: "stream_s" } }],
    ["conv_t", { conversation: { streamId: "stream_t" } }],
    ["conv_c", { conversation: { streamId: "stream_s" } }],
    ["conv_d", { conversation: { streamId: "stream_s" } }],
    ["conv_branch", { conversation: { streamId: "stream_tc" } }],
  ]),
  threadAnchorStreamById: new Map([
    ["msg_1", { streamId: "stream_t" }],
    ["msg_c", { streamId: "stream_s" }],
    ["msg_loose", { streamId: "stream_s" }],
  ]),
  conversationIdByMessageId: new Map([
    ["msg_c", "conv_c"],
    ["msg_d", "conv_d"],
  ]),
  parentConversationIdByBranchId: new Map([["conv_branch", "conv_c"]]),
}

describe("resolveDraftHomeStream", () => {
  it("resolves every scope under one root to that root", () => {
    expect(resolveDraftHomeStream("stream:stream_s", context)).toBe("stream_s")
    expect(resolveDraftHomeStream("stream:stream_t", context)).toBe("stream_s")
    expect(resolveDraftHomeStream("thread:msg_1", context)).toBe("stream_s")
    expect(resolveDraftHomeStream("board:reply:conv_s", context)).toBe("stream_s")
    expect(resolveDraftHomeStream("board:reply:conv_t", context)).toBe("stream_s")
    expect(resolveDraftHomeStream("board:branch-reply:conv_t", context)).toBe("stream_s")
    expect(resolveDraftHomeStream("board:subtopic:stream_t:msg_9", context)).toBe("stream_s")
  })
})

describe("resolveDraftConversation", () => {
  it("names the conversation a scope's message would belong to", () => {
    expect(resolveDraftConversation("board:reply:conv_c", context)).toBe("conv_c")
    expect(resolveDraftConversation("board:branch-reply:conv_branch", context)).toBe("conv_c")
    expect(resolveDraftConversation("board:subtopic:stream_s:msg_c", context)).toBe("conv_c")
    expect(resolveDraftConversation("thread:msg_c", context)).toBe("conv_c")
    expect(resolveDraftConversation("stream:stream_tc", context)).toBe("conv_c")
  })
})

describe("isDraftInHostPile", () => {
  it("takes the own, same-conversation, top-level-draft and top-level-host routes", () => {
    expect(isDraftInHostPile("thread:msg_c", "thread:msg_c", context)).toBe(true)
    expect(isDraftInHostPile("board:reply:conv_c", "thread:msg_c", context)).toBe(true)
    expect(isDraftInHostPile("thread:msg_loose", "stream:stream_s", context)).toBe(true)
    expect(isDraftInHostPile("stream:stream_s", "thread:msg_c", context)).toBe(true)
  })
})

describe("aside draft scopes", () => {
  const asideScope = asideDraftScope("stream_aside", "draft_1")

  it("round-trips a scope and rejects a malformed one", () => {
    expect(parseAsideDraftScope(asideScope)).toEqual({ asideId: "stream_aside", draftId: "draft_1" })
    expect(parseAsideDraftScope("aside:stream_aside")).toBeNull()
    expect(parseAsideDraftScope("aside:stream_aside:draft_1:extra")).toBeNull()
    expect(parseAsideDraftScope("stream:stream_aside")).toBeNull()
    expect(newAsideDraftScope("stream_aside")).toMatch(/^aside:stream_aside:draft_[0-9A-HJKMNP-TV-Z]{26}$/)
  })
})
