import { describe, expect, test } from "bun:test"
import { parseMessageContent } from "./content"

const MAX_MARKDOWN = 40_000

describe("parseMessageContent", () => {
  test("should store a message whose brackets would stall the parser as its text", () => {
    const hostile = [
      "[a](".repeat(MAX_MARKDOWN / 4),
      "[".repeat(MAX_MARKDOWN),
      `${"[".repeat(MAX_MARKDOWN - 6)}]x](y)`,
      `${"[".repeat(100)}${"x".repeat(MAX_MARKDOWN - 100)}`,
    ]

    const started = performance.now()
    const parsed = hostile.map((markdown) => parseMessageContent(markdown))
    const elapsedMs = performance.now() - started

    expect(parsed).toEqual(
      hostile.map((markdown) => ({
        json: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: markdown }] }] },
        pointers: [],
        formatted: false,
      }))
    )
    expect(elapsedMs).toBeLessThan(1000)
  })
})
