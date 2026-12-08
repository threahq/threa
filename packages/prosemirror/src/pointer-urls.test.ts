import { describe, expect, it } from "bun:test"
import {
  buildDocHref,
  buildQuoteHref,
  buildSharedMessageHref,
  parseAgentBlockHref,
  parseDocHref,
  parseMemoHref,
  parseMentionPointerHref,
  parseQuoteHref,
  parseSharedMessageHref,
} from "./pointer-urls"

describe("parseMentionPointerHref", () => {
  it("decodes user/persona/bot mention schemes to kind + id + type", () => {
    expect(parseMentionPointerHref("user:usr_1")).toEqual({ kind: "mention", mentionType: "user", id: "usr_1" })
    expect(parseMentionPointerHref("persona:persona_1")).toEqual({
      kind: "mention",
      mentionType: "persona",
      id: "persona_1",
    })
    expect(parseMentionPointerHref("bot:bot_1")).toEqual({ kind: "mention", mentionType: "bot", id: "bot_1" })
  })

  it("returns null when the id prefix mismatches the scheme (INV-64, INV-2)", () => {
    expect(parseMentionPointerHref("user:persona_1")).toBeNull()
    expect(parseMentionPointerHref("persona:usr_1")).toBeNull()
    expect(parseMentionPointerHref("bot:usr_1")).toBeNull()
    expect(parseMentionPointerHref("channel:usr_1")).toBeNull()
  })
})

describe("shared-message href", () => {
  it("round-trips a conversation-origin pointer with the third segment", () => {
    const href = buildSharedMessageHref({
      streamId: "stream_01ABC",
      messageId: "msg_01XYZ",
      conversationId: "conv_01DEF",
    })
    expect(href).toBe("shared-message:stream_01ABC/msg_01XYZ/conv_01DEF")
    expect(parseSharedMessageHref(href)).toEqual({
      streamId: "stream_01ABC",
      messageId: "msg_01XYZ",
      conversationId: "conv_01DEF",
      version: null,
      range: null,
    })
  })

  it("parses a legacy two-segment link with conversationId undefined (backward compat)", () => {
    expect(parseSharedMessageHref("shared-message:stream_1/msg_1")).toEqual({
      streamId: "stream_1",
      messageId: "msg_1",
      conversationId: undefined,
      version: null,
      range: null,
    })
  })
})

describe("parseMemoHref", () => {
  it("rejects ids with a path, query, or fragment suffix", () => {
    expect(parseMemoHref("memo:memo_123/extra")).toBeNull()
    expect(parseMemoHref("memo:memo_123?x=1")).toBeNull()
    expect(parseMemoHref("memo:memo_123#frag")).toBeNull()
    expect(parseMemoHref("memo:memo_123:more")).toBeNull()
  })
})

describe("reference pins", () => {
  const quote = { streamId: "stream_1", messageId: "msg_1", authorId: "usr_1", actorType: "user" }

  it("appends the version, and the range only alongside it", () => {
    expect(buildQuoteHref({ ...quote, version: 3 })).toBe("quote:stream_1/msg_1/usr_1/user?v=3")
    expect(buildQuoteHref({ ...quote, version: 3, range: { from: 4, to: 9 } })).toBe(
      "quote:stream_1/msg_1/usr_1/user?v=3&r=4-9"
    )
    expect(buildSharedMessageHref({ streamId: "stream_1", messageId: "msg_1", version: 2 })).toBe(
      "shared-message:stream_1/msg_1?v=2"
    )
    expect(
      buildSharedMessageHref({
        streamId: "stream_1",
        messageId: "msg_1",
        conversationId: "conv_1",
        version: 2,
        range: { from: 0, to: 3 },
      })
    ).toBe("shared-message:stream_1/msg_1/conv_1?v=2&r=0-3")
  })

  it("parses a pinned href back to the same values", () => {
    expect(parseQuoteHref("quote:stream_1/msg_1/usr_1/user?v=3&r=4-9")).toEqual({
      streamId: "stream_1",
      messageId: "msg_1",
      authorId: "usr_1",
      actorType: "user",
      version: 3,
      range: { from: 4, to: 9 },
      private: false,
    })
    expect(parseQuoteHref("quote:stream_1/msg_1")).toEqual({
      streamId: "stream_1",
      messageId: "msg_1",
      authorId: "",
      actorType: "user",
      version: null,
      range: null,
      private: false,
    })
  })

  it("should reject a private quote href that also carries an author or a pin", () => {
    expect(parseQuoteHref("quote:stream_1/msg_1/usr_1/user?private=1")).toBeNull()
    expect(parseQuoteHref("quote:stream_1/msg_1?private=1&v=2")).toBeNull()
  })

  it("rejects a malformed pin instead of reading the href as unpinned", () => {
    expect(parseQuoteHref("quote:stream_1/msg_1?v=abc")).toBeNull()
    expect(parseQuoteHref("quote:stream_1/msg_1?v=0")).toBeNull()
    expect(parseQuoteHref("quote:stream_1/msg_1?r=4-9")).toBeNull()
    expect(parseQuoteHref("quote:stream_1/msg_1?v=2&r=9-4")).toBeNull()
    expect(parseQuoteHref("quote:stream_1/msg_1?v=2&r=four")).toBeNull()
    expect(parseSharedMessageHref("shared-message:stream_1/msg_1?v=-1")).toBeNull()
  })
})

describe("parseAgentBlockHref", () => {
  it("rejects an author that is not an agent, so a human can never be rendered as one", () => {
    expect(parseAgentBlockHref("agent:usr_01HUMAN")).toBeNull()
    expect(parseAgentBlockHref("agent:01NOPREFIX")).toBeNull()
    expect(parseAgentBlockHref("agent:")).toBeNull()
  })
})

describe("doc hrefs", () => {
  it("builds and parses with and without a block id", () => {
    expect(buildDocHref({ docId: "stream_a" })).toBe("doc:stream_a")
    expect(buildDocHref({ docId: "stream_a", blockId: "blk_1" })).toBe("doc:stream_a#blk_1")
    expect(parseDocHref("doc:stream_a")).toEqual({ docId: "stream_a", blockId: null })
    expect(parseDocHref("doc:stream_a#blk_1")).toEqual({ docId: "stream_a", blockId: "blk_1" })
  })
})
