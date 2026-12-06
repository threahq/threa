import { describe, expect, test } from "bun:test"
import { parseMessageContent, resolveMessageContent } from "./content"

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

  test("should keep the text of every line when a message is stored unformatted", () => {
    const markdown = `first [@Ada](user:U0SYNTH01)\n\n${"[".repeat(1000)}\nlast`

    const parsed = parseMessageContent(markdown)

    expect(resolveMessageContent(parsed, () => "usr_never")).toEqual({
      contentJson: {
        type: "doc",
        content: ["first [@Ada](user:U0SYNTH01)", "[".repeat(1000), "last"].map((text) => ({
          type: "paragraph",
          content: [{ type: "text", text }],
        })),
      },
      contentMarkdown: `first [@Ada](user:U0SYNTH01)\n\n${"[".repeat(1000)}\n\nlast`,
    })
  })

  test("should parse a long message full of real links and mentions", () => {
    const markdown = "[@Ada](user:U0SYNTH01) see [the notes](https://example.test/notes/2026) ".repeat(500)

    const parsed = parseMessageContent(markdown)

    expect({ formatted: parsed.formatted, pointers: parsed.pointers.length }).toEqual({
      formatted: true,
      pointers: 500,
    })
  })
})
