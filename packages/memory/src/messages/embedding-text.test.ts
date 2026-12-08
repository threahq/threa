import { describe, expect, it } from "bun:test"
import { SUMMARY_MAX_CHARS, TOPIC_MAX_CHARS, buildMessageEmbeddingText } from "./embedding-text"

describe("buildMessageEmbeddingText", () => {
  it("should keep only the last 3 preceding messages when more are passed", () => {
    const text = buildMessageEmbeddingText({
      streamType: "channel",
      streamName: "engineering",
      topic: null,
      summary: null,
      anchor: null,
      preceding: ["msg 1", "msg 2", "msg 3", "msg 4", "msg 5"],
      content: "yes, ship it",
    })

    expect(text).toBe("channel: engineering\nmsg 3\nmsg 4\nmsg 5\n\nyes, ship it")
  })

  it("should order header, anchor, preceding, blank line, then content", () => {
    const text = buildMessageEmbeddingText({
      streamType: "thread",
      streamName: null,
      topic: null,
      summary: null,
      anchor: "should we ship the search change today?",
      preceding: ["I think so", "any blockers?"],
      content: "yes, ship it",
    })

    expect(text).toBe("thread\nshould we ship the search change today?\nI think so\nany blockers?\n\nyes, ship it")
  })

  it("should truncate the topic to TOPIC_MAX_CHARS and the summary to SUMMARY_MAX_CHARS", () => {
    const topic = "t".repeat(TOPIC_MAX_CHARS + 50)
    const summary = "s".repeat(SUMMARY_MAX_CHARS + 50)
    const text = buildMessageEmbeddingText({
      streamType: "channel",
      streamName: "engineering",
      topic,
      summary,
      anchor: null,
      preceding: [],
      content: "yes, ship it",
    })

    expect(text).toBe(
      `channel: engineering\n${"t".repeat(TOPIC_MAX_CHARS)}\n${"s".repeat(SUMMARY_MAX_CHARS)}\n\nyes, ship it`
    )
  })
})
