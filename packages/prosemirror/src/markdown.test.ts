import { describe, expect, it } from "bun:test"
import { normalizeMarkdownTables, parseMarkdown, serializeToMarkdown } from "./markdown"
import { privateQuoteAttrs } from "./pointer-urls"
import type { JSONContent } from "@threahq/types"

describe("@threahq/prosemirror markdown links", () => {
  it("keeps a #-leading link label as text — [#1358](https url) is a titled link, not a channel", () => {
    const parsed = parseMarkdown("PR open: [#1358](https://github.com/threahq/threa/pull/1358).")

    expect(parsed.content?.[0]?.content).toEqual([
      { type: "text", text: "PR open: " },
      {
        type: "text",
        text: "#1358",
        marks: [{ type: "link", attrs: { href: "https://github.com/threahq/threa/pull/1358" } }],
      },
      { type: "text", text: "." },
    ])
  })

  it("keeps an @-leading link label as text — [@handle](https url) is a titled link, not a mention", () => {
    const parsed = parseMarkdown("[@octocat](https://github.com/octocat)")

    expect(parsed.content?.[0]?.content).toEqual([
      {
        type: "text",
        text: "@octocat",
        marks: [{ type: "link", attrs: { href: "https://github.com/octocat" } }],
      },
    ])
  })
})

describe("@threahq/prosemirror markdown attachment metadata", () => {
  it("round-trips attachment labels that contain brackets and backslashes", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "attachmentReference",
              attrs: {
                id: "attach_456",
                filename: "report[final]\\v2].pdf",
                mimeType: "application/pdf",
                sizeBytes: 512,
                status: "uploaded",
                imageIndex: null,
                error: null,
                display: "pill",
              },
            },
          ],
        },
      ],
    }

    const markdown = serializeToMarkdown(doc)
    expect(markdown).toBe(
      '[report\\[final\\]\\\\v2\\].pdf](attachment:attach_456 "threa-attachment:filename=report%5Bfinal%5D%5Cv2%5D.pdf&mimeType=application%2Fpdf&sizeBytes=512")'
    )

    const parsed = parseMarkdown(markdown)
    expect(parsed.content?.[0]?.content?.[0]).toEqual({
      type: "attachmentReference",
      attrs: {
        id: "attach_456",
        filename: "report[final]\\v2].pdf",
        mimeType: "application/pdf",
        sizeBytes: 512,
        status: "uploaded",
        imageIndex: null,
        error: null,
        display: "pill",
      },
    })
  })
})

describe("@threahq/prosemirror emoji parsing", () => {
  it("parses emoji shortcodes as atom nodes by default for wire-format round trips", () => {
    const parsed = parseMarkdown(":rocket:", undefined, (shortcode) => (shortcode === "rocket" ? "🚀" : null))

    expect(parsed.content?.[0]?.content?.[0]).toEqual({
      type: "emoji",
      attrs: { shortcode: "rocket", emoji: "🚀" },
    })
  })
})

describe("@threahq/prosemirror quote reply round-trip", () => {
  it("parses old format (no authorId/actorType) for backward compatibility", () => {
    const markdown = "> Hello world\n> — [Kristoffer](quote:stream_01XYZ/msg_01ABC)"
    const parsed = parseMarkdown(markdown)

    expect(parsed.content?.[0]).toEqual({
      type: "quoteReply",
      attrs: {
        messageId: "msg_01ABC",
        streamId: "stream_01XYZ",
        authorName: "Kristoffer",
        authorId: "",
        actorType: "user",
        snippet: "Hello world",
      },
    })
  })

  it("round-trips quoteReply through markdown", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "quoteReply",
          attrs: {
            messageId: "msg_01KNGTTZJYCBZ8X4FEVX8YFBB3",
            streamId: "stream_01KJMS776MNP2Q382MJ639Y2JD",
            authorName: "Alice",
            authorId: "usr_01AL",
            actorType: "user",
            snippet: "Gärna! Har du automatiskt mirroring?",
          },
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Ja, det har jag!" }],
        },
      ],
    }

    const markdown = serializeToMarkdown(doc)
    const parsed = parseMarkdown(markdown)

    expect(parsed.content?.[0]).toEqual({
      type: "quoteReply",
      attrs: {
        messageId: "msg_01KNGTTZJYCBZ8X4FEVX8YFBB3",
        streamId: "stream_01KJMS776MNP2Q382MJ639Y2JD",
        authorName: "Alice",
        authorId: "usr_01AL",
        actorType: "user",
        snippet: "Gärna! Har du automatiskt mirroring?",
      },
    })
  })

  it("should carry a private quote as ids alone when it round-trips through markdown", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        { type: "quoteReply", attrs: privateQuoteAttrs({ streamId: "stream_01XYZ", messageId: "msg_01ABC" }) },
        { type: "paragraph", content: [{ type: "text", text: "after" }] },
      ],
    }

    const markdown = serializeToMarkdown(doc)

    expect({ markdown, parsed: parseMarkdown(markdown) }).toEqual({
      markdown: "> — [Private quote](quote:stream_01XYZ/msg_01ABC?private=1)\n\nafter",
      parsed: doc,
    })
  })

  it("round-trips a sharedMessage node losslessly", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "sharedMessage",
          attrs: {
            messageId: "msg_01ABC",
            streamId: "stream_01XYZ",
            authorName: "Ariadne",
            authorId: "",
            actorType: "user",
          },
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "FYI" }],
        },
      ],
    }

    const markdown = serializeToMarkdown(doc)
    expect(markdown).toBe("Shared a message from [Ariadne](shared-message:stream_01XYZ/msg_01ABC)\n\nFYI")

    const parsed = parseMarkdown(markdown)
    expect(parsed.content?.[0]).toEqual({
      type: "sharedMessage",
      attrs: {
        messageId: "msg_01ABC",
        streamId: "stream_01XYZ",
        authorName: "Ariadne",
        authorId: "",
        actorType: "user",
      },
    })
    expect(parsed.content?.[1]?.type).toBe("paragraph")
  })
})

describe("@threahq/prosemirror memo embed round-trip", () => {
  it("round-trips an inline memoEmbed node losslessly", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "memoEmbed", attrs: { memoId: "memo_01ABC", title: "Auth rewrite" } }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "See above." }],
        },
      ],
    }

    const markdown = serializeToMarkdown(doc)
    expect(markdown).toBe("[Auth rewrite](memo:memo_01ABC)\n\nSee above.")

    const parsed = parseMarkdown(markdown)
    expect(parsed.content?.[0]).toEqual({
      type: "paragraph",
      content: [{ type: "memoEmbed", attrs: { memoId: "memo_01ABC", title: "Auth rewrite" } }],
    })
    expect(parsed.content?.[1]?.type).toBe("paragraph")
  })
})

describe("@threahq/prosemirror in-app link node serialization", () => {
  it("serializes an inAppLink node to a normal [name](url) markdown link", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "see " },
            {
              type: "inAppLink",
              attrs: {
                url: "https://app.threa.io/w/ws_1/s/stream_1",
                streamId: "stream_1",
                messageId: null,
                name: "#design",
              },
            },
            { type: "text", text: " thanks" },
          ],
        },
      ],
    }

    expect(serializeToMarkdown(doc)).toBe("see [#design](https://app.threa.io/w/ws_1/s/stream_1) thanks")
  })
})

describe("@threahq/prosemirror giphy embed round-trip", () => {
  const GIF_URL = "https://media3.giphy.com/media/abc123/200w.gif?cid=xyz&rid=200w.gif"

  it("round-trips an inline giphyEmbed node losslessly", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "giphyEmbed", attrs: { giphyUrl: GIF_URL, title: "happy cat" } }] },
      ],
    }

    const markdown = serializeToMarkdown(doc)
    const parsed = parseMarkdown(markdown)
    expect(parsed.content?.[0]).toEqual({
      type: "paragraph",
      content: [{ type: "giphyEmbed", attrs: { giphyUrl: GIF_URL, title: "happy cat" } }],
    })
  })
})

describe("@threahq/prosemirror mention/channel pointer round-trip (INV-64)", () => {
  const cases: Array<{ name: string; node: JSONContent; md: string }> = [
    {
      name: "user",
      node: { type: "mention", attrs: { id: "usr_123", slug: "pierre", mentionType: "user" } },
      md: "[@pierre](user:usr_123)",
    },
    {
      name: "persona",
      node: { type: "mention", attrs: { id: "persona_ariadne", slug: "ariadne", mentionType: "persona" } },
      md: "[@ariadne](persona:persona_ariadne)",
    },
    {
      name: "bot",
      node: { type: "mention", attrs: { id: "bot_pi", slug: "pi", mentionType: "bot" } },
      md: "[@pi](bot:bot_pi)",
    },
    {
      name: "broadcast here",
      node: { type: "mention", attrs: { id: "broadcast:here", slug: "here", mentionType: "broadcast" } },
      md: "[@here](broadcast:here)",
    },
    {
      name: "broadcast channel",
      node: { type: "mention", attrs: { id: "broadcast:channel", slug: "channel", mentionType: "broadcast" } },
      md: "[@channel](broadcast:channel)",
    },
    {
      name: "channelLink",
      node: { type: "channelLink", attrs: { id: "stream_general", slug: "general" } },
      md: "[#general](channel:stream_general)",
    },
  ]

  for (const c of cases) {
    it(`parses the ${c.name} pointer back to its node`, () => {
      const parsed = parseMarkdown(c.md)
      expect(parsed.content?.[0]?.content?.[0]).toEqual(c.node)
    })

    it(`round-trips ${c.name} md → json → md losslessly`, () => {
      expect(serializeToMarkdown(parseMarkdown(c.md))).toBe(c.md)
    })
  }

  it("keeps bare @slug as lenient input (unresolved id = slug)", () => {
    const parsed = parseMarkdown("Hey @pierre")
    expect(parsed.content?.[0]?.content?.[1]).toEqual({
      type: "mention",
      attrs: { id: "pierre", slug: "pierre", mentionType: "user" },
    })
  })

  it("serializes an unresolved mention (id === slug) as bare @slug", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "mention", attrs: { id: "pierre", slug: "pierre", mentionType: "user" } }],
        },
      ],
    }
    expect(serializeToMarkdown(doc)).toBe("@pierre")
  })

  it("does not materialize a channel pointer whose id lacks the stream_ prefix", () => {
    const parsed = parseMarkdown("[#x](channel:not_stream)")
    const nodes = parsed.content?.[0]?.content ?? []
    expect(nodes.some((node) => node.type === "channelLink" && node.attrs?.id === "not_stream")).toBe(false)
  })

  it("does not materialize a mention pointer whose id prefix mismatches the scheme", () => {
    const parsed = parseMarkdown("[@x](user:persona_1)")
    const nodes = parsed.content?.[0]?.content ?? []
    expect(nodes.some((node) => node.type === "mention" && node.attrs?.id === "persona_1")).toBe(false)
  })
})

describe("mention/channel whitespace boundary", () => {
  it("should not parse @ as mention in email addresses", () => {
    const result = parseMarkdown("test@gmail.com")
    const content = result.content?.[0]?.content

    expect(content).toHaveLength(1)
    expect(content?.[0]).toEqual({ type: "text", text: "test@gmail.com" })
  })

  it("keeps sentence punctuation and wrapping parens outside the token", () => {
    expect(parseMarkdown("thanks @kris. (see #general)").content?.[0]?.content).toEqual([
      { type: "text", text: "thanks " },
      { type: "mention", attrs: { id: "kris", slug: "kris", mentionType: "user" } },
      { type: "text", text: ". (see " },
      { type: "channelLink", attrs: { id: "general", slug: "general" } },
      { type: "text", text: ")" },
    ])
  })
})

describe("mention/channel roster lookups", () => {
  it("chips only slugs the lookups know, leaving the rest as the typed text", () => {
    const parsed = parseMarkdown(
      "@kris ping @nobody in #general not #nowhere",
      (slug) => (slug === "kris" ? "user" : null),
      undefined,
      { isKnownChannel: (slug) => slug === "general" }
    )

    expect(parsed.content?.[0]?.content).toEqual([
      { type: "mention", attrs: { id: "kris", slug: "kris", mentionType: "user" } },
      { type: "text", text: " ping " },
      { type: "text", text: "@nobody" },
      { type: "text", text: " in " },
      { type: "channelLink", attrs: { id: "general", slug: "general" } },
      { type: "text", text: " not " },
      { type: "text", text: "#nowhere" },
    ])
  })
})

describe("slash command boundary", () => {
  it("does not claim a leading filepath as a slash command (paste regression)", () => {
    const result = parseMarkdown("/User/kristofferremback/dev/personal")
    const content = result.content?.[0]?.content

    expect(content).toEqual([{ type: "text", text: "/User/kristofferremback/dev/personal" }])
  })

  it("does not materialize a command node for an unknown name when isKnownCommand is supplied", () => {
    const result = parseMarkdown("/User", undefined, undefined, { isKnownCommand: (name) => name === "help" })
    const content = result.content?.[0]?.content

    expect(content).toEqual([{ type: "text", text: "/User" }])
  })
})

describe("@threahq/prosemirror table round-trip", () => {
  function cell(type: "tableHeader" | "tableCell", text: string): JSONContent {
    return {
      type,
      attrs: { colspan: 1, rowspan: 1, colwidth: null },
      content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : undefined }],
    }
  }

  it("round-trips a table losslessly through markdown", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            { type: "tableRow", content: [cell("tableHeader", "h1"), cell("tableHeader", "h2")] },
            { type: "tableRow", content: [cell("tableCell", "a"), cell("tableCell", "b")] },
          ],
        },
      ],
    }
    const reparsed = parseMarkdown(serializeToMarkdown(doc))
    expect(reparsed.content?.[0]).toEqual(doc.content![0])
  })

  it("escapes pipes in cell content and round-trips them back", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            { type: "tableRow", content: [cell("tableHeader", "code"), cell("tableHeader", "desc")] },
            { type: "tableRow", content: [cell("tableCell", "a | b"), cell("tableCell", "or")] },
          ],
        },
      ],
    }
    const markdown = serializeToMarkdown(doc)
    expect(markdown).toContain("a \\| b")
    const reparsed = parseMarkdown(markdown)
    expect(reparsed.content?.[0]?.content?.[1]?.content?.[0]).toEqual(cell("tableCell", "a | b"))
  })

  it("treats a paragraph that just contains pipes as plain text, not a table", () => {
    // No separator row → not a table, even though the line is pipe-laden.
    const parsed = parseMarkdown("foo | bar")
    expect(parsed.content?.[0]?.type).toBe("paragraph")
  })

  it("serializes a CellSelection-style slice of bare tableRows as a single table", () => {
    // ProseMirror's CellSelection produces a slice whose top-level children
    // are bare `tableRow` nodes (no enclosing `table`). The copy handler
    // wraps that in a doc and feeds it to `serializeToMarkdown`, so we need
    // to recognize this shape.
    const sliceDoc: JSONContent = {
      type: "doc",
      content: [
        { type: "tableRow", content: [cell("tableHeader", "a"), cell("tableHeader", "b")] },
        { type: "tableRow", content: [cell("tableCell", "1"), cell("tableCell", "2")] },
      ],
    }
    expect(serializeToMarkdown(sliceDoc)).toBe(["| a | b |", "| --- | --- |", "| 1 | 2 |"].join("\n"))
  })
})

describe("@threahq/prosemirror normalizeMarkdownTables", () => {
  it("collapses blank lines between pipe rows so LLM tables parse", () => {
    const input = ["| a | b |", "| --- | --- |", "", "| 1 | 2 |", "", "| 3 | 4 |"].join("\n")
    const normalized = normalizeMarkdownTables(input)
    expect(normalized).toBe(["| a | b |", "| --- | --- |", "| 1 | 2 |", "| 3 | 4 |"].join("\n"))
  })

  it("leaves blank lines inside fenced code blocks untouched", () => {
    // A markdown sample shown inside a code fence must not be rewritten — the
    // user is documenting the literal source, not asking us to render it.
    const input = ["```", "| a | b |", "", "| --- | --- |", "```"].join("\n")
    expect(normalizeMarkdownTables(input)).toBe(input)
  })
})

describe("@threahq/prosemirror nested list round-trip", () => {
  const nestedBulletDoc: JSONContent = {
    type: "doc",
    content: [
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }] },
          {
            type: "listItem",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "two" }] },
              {
                type: "bulletList",
                content: [
                  {
                    type: "listItem",
                    content: [{ type: "paragraph", content: [{ type: "text", text: "nested" }] }],
                  },
                  {
                    type: "listItem",
                    content: [
                      { type: "paragraph", content: [{ type: "text", text: "deep parent" }] },
                      {
                        type: "orderedList",
                        content: [
                          {
                            type: "listItem",
                            content: [{ type: "paragraph", content: [{ type: "text", text: "deepest" }] }],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
          { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "three" }] }] },
        ],
      },
    ],
  }

  it("round-trips nested bullet and ordered lists through markdown", () => {
    const markdown = serializeToMarkdown(nestedBulletDoc)
    const parsed = parseMarkdown(markdown)
    expect(parsed).toEqual(nestedBulletDoc)
  })

  it("keeps bullet and ordered runs at the same level as separate lists", () => {
    const parsed = parseMarkdown("- one\n1. first")
    expect(parsed.content?.map((n) => n.type)).toEqual(["bulletList", "orderedList"])
  })
})

describe("@threahq/prosemirror blockquote paragraph round-trip", () => {
  it("round-trips a multi-paragraph blockquote", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "quoted line one" }] },
            { type: "paragraph", content: [{ type: "text", text: "quoted line two" }] },
          ],
        },
      ],
    }
    const markdown = serializeToMarkdown(doc)
    expect(markdown).toBe("> quoted line one\n> quoted line two")
    expect(parseMarkdown(markdown)).toEqual(doc)
  })
})

describe("@threahq/prosemirror blockquote empty-paragraph round-trip", () => {
  it("preserves an empty paragraph between quoted paragraphs", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "one" }] },
            { type: "paragraph" },
            { type: "paragraph", content: [{ type: "text", text: "two" }] },
          ],
        },
      ],
    }
    const markdown = serializeToMarkdown(doc)
    expect(markdown).toBe("> one\n>\n> two")
    expect(parseMarkdown(markdown)).toEqual(doc)
  })
})

describe("@threahq/prosemirror reference pins", () => {
  const pinnedQuote: JSONContent = {
    type: "quoteReply",
    attrs: {
      messageId: "msg_01ABC",
      streamId: "stream_01XYZ",
      authorName: "Kristoffer",
      authorId: "usr_01KR",
      actorType: "user",
      snippet: "**world**",
      version: 3,
      range: { from: 7, to: 12 },
    },
  }

  it("round-trips a quote pinned to a version and a range", () => {
    const markdown = serializeToMarkdown({ type: "doc", content: [pinnedQuote] })
    expect(markdown).toBe("> **world**\n>\n> — [Kristoffer](quote:stream_01XYZ/msg_01ABC/usr_01KR/user?v=3&r=7-12)")
    expect(parseMarkdown(markdown).content?.[0]).toEqual(pinnedQuote)
  })

  it("parses a legacy unpinned quote without inventing pin attrs", () => {
    const parsed = parseMarkdown("> Hello\n>\n> — [Kristoffer](quote:stream_01XYZ/msg_01ABC/usr_01KR/user)")
    expect(parsed.content?.[0]?.attrs).toEqual({
      messageId: "msg_01ABC",
      streamId: "stream_01XYZ",
      authorName: "Kristoffer",
      authorId: "usr_01KR",
      actorType: "user",
      snippet: "Hello",
    })
  })

  it("round-trips a shared message pinned to a version and a range", () => {
    const node: JSONContent = {
      type: "sharedMessage",
      attrs: {
        messageId: "msg_01XYZ",
        streamId: "stream_01ABC",
        authorName: "Alice",
        authorId: "",
        actorType: "user",
        version: 4,
        range: { from: 1, to: 6 },
      },
    }
    const markdown = serializeToMarkdown({ type: "doc", content: [node] })
    expect(markdown).toBe("Shared a message from [Alice](shared-message:stream_01ABC/msg_01XYZ?v=4&r=1-6)")
    expect(parseMarkdown(markdown).content?.[0]).toEqual(node)
  })
})

describe("@threahq/prosemirror agent block round-trip", () => {
  const block = (content: JSONContent[], attrs?: Record<string, unknown>): JSONContent => ({
    type: "doc",
    content: [
      {
        type: "agentBlock",
        attrs: { authorId: "persona_01ARIADNE", authorName: "Ariadne", ...attrs },
        content,
      },
    ],
  })

  it("round-trips paragraphs, lists and code without losing the attribution", () => {
    const doc = block([
      { type: "paragraph", content: [{ type: "text", text: "Two options." }] },
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "keep it" }] }] },
          { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "drop it" }] }] },
        ],
      },
      { type: "codeBlock", attrs: { language: "ts" }, content: [{ type: "text", text: "const a = 1" }] },
    ])
    expect(parseMarkdown(serializeToMarkdown(doc))).toEqual(doc)
  })

  it("parses an attribution naming a non-agent id as an ordinary blockquote", () => {
    const parsed = parseMarkdown("> — [Alice](agent:usr_01HUMAN)\n>\n> not an agent")
    expect(parsed.content?.[0]?.type).toBe("blockquote")
  })
})

describe("@threahq/prosemirror markdown math", () => {
  const inline = (tex: string): JSONContent => ({ type: "math", attrs: { tex, display: false } })
  const block = (tex: string): JSONContent => ({ type: "math", attrs: { tex, display: true } })

  it("parses inline math as a node, delimiters and all", () => {
    expect(parseMarkdown("Euler: $e^{i\\pi}+1=0$ holds").content?.[0]?.content).toEqual([
      { type: "text", text: "Euler: " },
      inline("e^{i\\pi}+1=0"),
      { type: "text", text: " holds" },
    ])
  })

  it("parses `\\(…\\)` and `\\[…\\]`, which is what an LLM answer pastes in", () => {
    expect(parseMarkdown("see \\(x^2\\)").content?.[0]?.content).toEqual([
      { type: "text", text: "see " },
      inline("x^2"),
    ])
    expect(parseMarkdown("\\[\\frac{9}{31}\\]").content?.[0]?.content).toEqual([block("\\frac{9}{31}")])
  })

  it("leaves prices alone", () => {
    expect(parseMarkdown("costs $5 and $10").content?.[0]?.content).toEqual([
      { type: "text", text: "costs $5 and $10" },
    ])
  })

  it("round-trips a paragraph holding both kinds", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "where " }, inline("n > 0")] },
        { type: "paragraph", content: [block("\\sum_{i=1}^{n} i")] },
      ],
    }
    expect(parseMarkdown(serializeToMarkdown(doc))).toEqual(doc)
  })
})

describe("@threahq/prosemirror inline mark nesting", () => {
  const text = (value: string, marks: JSONContent["marks"]): JSONContent => ({ type: "text", text: value, marks })
  const link = { type: "link", attrs: { href: "https://x.io" } }
  const paragraph = (...content: JSONContent[]): JSONContent => ({
    type: "doc",
    content: [{ type: "paragraph", content }],
  })

  it.each([
    "[plain **bold** tail](https://x.io)",
    "**plain [link](https://x.io) tail**",
    "[plain `code` tail](https://x.io)",
    "see [`foo`](https://x.io) and **`bar`** here",
    "[a](https://x.io/a)[b](https://x.io/b)",
  ])("should round-trip %s when marks span differently marked words", (markdown) => {
    expect(serializeToMarkdown(parseMarkdown(markdown))).toBe(markdown)
  })

  it.each([
    [[{ type: "bold" }, { type: "code" }], "**`x`**"],
    [[link, { type: "code" }], "[`x`](https://x.io)"],
    [[link, { type: "bold" }], "**[x](https://x.io)**"],
    [[{ type: "bold" }, link], "[**x**](https://x.io)"],
  ])("should keep code innermost when the stored mark order is %j", (marks, expected) => {
    expect(serializeToMarkdown(paragraph(text("x", marks)))).toBe(expected)
  })
})

describe("@threahq/prosemirror task lists and inline images", () => {
  const p = (text: string): JSONContent => ({ type: "paragraph", content: [{ type: "text", text }] })
  const task = (checked: boolean, ...content: JSONContent[]): JSONContent => ({
    type: "taskItem",
    attrs: { checked },
    content,
  })
  const item = (...content: JSONContent[]): JSONContent => ({ type: "listItem", content })
  const imageMeta = "threa-attachment:filename=a.png&mimeType=image%2Fpng&sizeBytes=10"
  const imageAttrs = {
    id: "att_1",
    filename: "a.png",
    mimeType: "image/png",
    sizeBytes: 10,
    status: "uploaded",
    imageIndex: null,
    error: null,
  }

  it.each<[string, string, JSONContent[]]>([
    [
      "a flat task list",
      "- [ ] a\n- [x] b",
      [{ type: "taskList", content: [task(false, p("a")), task(true, p("b"))] }],
    ],
    [
      "a task list nested under a bullet",
      "- a\n  - [x] b",
      [{ type: "bulletList", content: [item(p("a"), { type: "taskList", content: [task(true, p("b"))] })] }],
    ],
    [
      "a bullet list nested under a task",
      "- [ ] a\n  - b",
      [{ type: "taskList", content: [task(false, p("a"), { type: "bulletList", content: [item(p("b"))] })] }],
    ],
    [
      "a task run followed by a bullet run",
      "- [ ] a\n\n- b",
      [
        { type: "taskList", content: [task(false, p("a"))] },
        { type: "bulletList", content: [item(p("b"))] },
      ],
    ],
    [
      "an inline image attachment",
      `[a.png](attachment:att_1 "${imageMeta}&display=inline")`,
      [{ type: "paragraph", content: [{ type: "attachmentReference", attrs: { ...imageAttrs, display: "inline" } }] }],
    ],
    [
      "a pill attachment",
      `[a.png](attachment:att_1 "${imageMeta}")`,
      [{ type: "paragraph", content: [{ type: "attachmentReference", attrs: { ...imageAttrs, display: "pill" } }] }],
    ],
    [
      "an external image",
      "![alt](https://example.com/x.png)",
      [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "!" },
            { type: "text", text: "alt", marks: [{ type: "link", attrs: { href: "https://example.com/x.png" } }] },
          ],
        },
      ],
    ],
  ])("should round trip when given %s", (_label, markdown, content) => {
    const parsed = parseMarkdown(markdown)

    expect({ content: parsed.content, markdown: serializeToMarkdown(parsed) }).toEqual({ content, markdown })
  })

  it.each([
    ["an uppercase check", "- [X] a", "- [x] a"],
    ["inline marks, a link, a mention and an emoji in a task", "- [ ] **b** [l](https://x.io) @alice :smile:", null],
    [
      "an inline image whose label escapes a bracket",
      `[a\\]b.png](attachment:att_1 "${imageMeta.replace("a.png", "a%5Db.png")}&display=inline")`,
      null,
    ],
    ["a paragraph opening with a bang", "!important thing", null],
    ["an ordered run followed by a task run", "1. a\n- [ ] b", "1. a\n\n- [ ] b"],
  ])("should serialize %s stably", (_label, markdown, expected) => {
    expect(serializeToMarkdown(parseMarkdown(markdown))).toBe(expected ?? markdown)
  })

  it("should end the task list when a plain bullet follows at the same level", () => {
    expect(parseMarkdown("- [ ] a\n- b").content).toEqual([
      { type: "taskList", content: [task(false, p("a"))] },
      { type: "bulletList", content: [item(p("b"))] },
    ])
  })
})

describe("@threahq/prosemirror doc embed round-trip", () => {
  const paragraph = (content: JSONContent[]): JSONContent => ({
    type: "doc",
    content: [{ type: "paragraph", content }],
  })

  it("round-trips with and without a block id", () => {
    const doc = paragraph([
      { type: "docEmbed", attrs: { docId: "stream_a", blockId: null, title: "Plan" } },
      { type: "text", text: " and " },
      { type: "docEmbed", attrs: { docId: "stream_b", blockId: "blk_1", title: "Spec" } },
    ])
    const markdown = serializeToMarkdown(doc)
    expect(markdown).toBe("[Plan](doc:stream_a) and [Spec](doc:stream_b#blk_1)")
    expect(parseMarkdown(markdown)).toEqual(doc)
  })
})

describe("@threahq/prosemirror hard break round-trip", () => {
  const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
    type: "text",
    text: value,
    ...(marks ? { marks } : {}),
  })
  const hardBreak: JSONContent = { type: "hardBreak" }

  it.each<[string, JSONContent, string]>([
    [
      "a paragraph",
      { type: "paragraph", content: [text("line one"), hardBreak, text("line two")] },
      "line one\\\nline two",
    ],
    [
      "a heading",
      { type: "heading", attrs: { level: 2 }, content: [text("title"), hardBreak, text("subtitle")] },
      "## title\\\nsubtitle",
    ],
    ["two breaks in a row", { type: "paragraph", content: [text("a"), hardBreak, hardBreak, text("b")] }, "a\\\n\\\nb"],
    [
      "a break between bold runs",
      {
        type: "paragraph",
        content: [text("bold", [{ type: "bold" }]), hardBreak, text("more", [{ type: "bold" }])],
      },
      "**bold**\\\n**more**",
    ],
  ])("should keep the line break in %s", (_name, block, markdown) => {
    const doc: JSONContent = { type: "doc", content: [block] }
    expect({ markdown: serializeToMarkdown(doc), parsed: parseMarkdown(serializeToMarkdown(doc)) }).toEqual({
      markdown,
      parsed: doc,
    })
  })

  it("should keep the line break in a list item", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [
            { type: "listItem", content: [{ type: "paragraph", content: [text("one"), hardBreak, text("two")] }] },
            { type: "listItem", content: [{ type: "paragraph", content: [text("three")] }] },
          ],
        },
      ],
    }
    expect(parseMarkdown(serializeToMarkdown(doc))).toEqual(parseMarkdown("- one\\\ntwo\n- three"))
    expect(parseMarkdown("- one\\\ntwo\n- three").content?.[0].content?.[0].content?.[0].content).toEqual([
      text("one"),
      hardBreak,
      text("two"),
    ])
  })

  it("should leave a code block line that ends in a backslash alone", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [{ type: "codeBlock", attrs: { language: "sh" }, content: [text("make \\\n  build")] }],
    }
    expect(parseMarkdown(serializeToMarkdown(doc))).toEqual(doc)
  })

  it.each<[string, JSONContent[]]>([
    [
      "a list item ending in a literal backslash",
      [
        {
          type: "bulletList",
          content: [
            { type: "listItem", content: [{ type: "paragraph", content: [text("C:\\")] }] },
            { type: "listItem", content: [{ type: "paragraph", content: [text("two")] }] },
          ],
        },
      ],
    ],
    [
      "a literal backslash right before a break",
      [{ type: "paragraph", content: [text("C:\\"), hardBreak, text("next")] }],
    ],
    [
      "a quoted paragraph followed by another",
      [
        {
          type: "blockquote",
          content: [
            { type: "paragraph", content: [text("C:\\")] },
            { type: "paragraph", content: [text("b")] },
          ],
        },
      ],
    ],
  ])("should keep the structure of %s", (_name, content) => {
    const doc = { type: "doc", content }
    expect(parseMarkdown(serializeToMarkdown(doc))).toEqual(doc)
  })

  it("should read an escaped backslash at the end of a line as one backslash, not a break", () => {
    expect(parseMarkdown("a\\\\\nb")).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [text("a\\")] },
        { type: "paragraph", content: [text("b")] },
      ],
    })
  })

  it("should write a break in a table cell as a cell line break", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  attrs: { colspan: 1, rowspan: 1, colwidth: null },
                  content: [{ type: "paragraph", content: [text("a"), hardBreak, text("b")] }],
                },
              ],
            },
          ],
        },
      ],
    }
    expect(serializeToMarkdown(doc).split("\n")[0]).toBe("| a<br>b |")
  })
})
