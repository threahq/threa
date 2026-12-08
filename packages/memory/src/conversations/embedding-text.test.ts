import { describe, expect, it } from "bun:test"
import { buildConversationEmbeddingText } from "./embedding-text"

describe("buildConversationEmbeddingText", () => {
  it("joins topic, summary and opening on their own lines, dropping blanks", () => {
    expect(
      buildConversationEmbeddingText({
        topicSummary: " Choosing the launch date ",
        summary: null,
        opening: "Should we go in May?",
      })
    ).toBe("Choosing the launch date\nShould we go in May?")
  })
})
