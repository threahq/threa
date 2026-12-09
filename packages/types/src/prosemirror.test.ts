import { describe, expect, it } from "bun:test"

import { isThreaDocument, validateContent, type JSONContent } from "./prosemirror"

const pinnedQuote = (attrs: Record<string, unknown>): JSONContent => ({
  type: "doc",
  content: [
    {
      type: "quoteReply",
      attrs: {
        messageId: "msg_1",
        streamId: "stream_1",
        authorName: "Alice",
        authorId: "usr_1",
        actorType: "user",
        snippet: "hello",
        ...attrs,
      },
    },
  ],
})

const agentBlock = (attrs: Record<string, unknown>) => ({
  type: "doc",
  content: [
    {
      type: "agentBlock",
      attrs,
      content: [{ type: "paragraph", content: [{ type: "text", text: "Two options." }] }],
    },
  ],
})

describe("reference pins survive validation", () => {
  it("keeps version and range on a quoteReply", () => {
    const doc = pinnedQuote({ version: 2, range: { from: 1, to: 6 } })
    expect(validateContent(doc) as JSONContent).toEqual(doc)
  })

  it("rejects a reversed range and a range without a version", () => {
    expect(isThreaDocument(pinnedQuote({ version: 1, range: { from: 3, to: 2 } }))).toBe(false)
    expect(isThreaDocument(pinnedQuote({ range: { from: 0, to: 3 } }))).toBe(false)
    expect(isThreaDocument(pinnedQuote({ version: null, range: { from: 0, to: 3 } }))).toBe(false)
  })
})

describe("agentBlock validation", () => {
  it("accepts a stored agent block for a persona or a bot", () => {
    expect(isThreaDocument(agentBlock({ authorId: "persona_1", authorName: "Ariadne" }))).toBe(true)
    expect(isThreaDocument(agentBlock({ authorId: "bot_1", authorName: "Deploybot" }))).toBe(true)
  })

  it("rejects an agent block whose author is not an agent id, or whose name is empty", () => {
    expect(isThreaDocument(agentBlock({ authorId: "", authorName: "Ariadne" }))).toBe(false)
    expect(isThreaDocument(agentBlock({ authorId: "usr_01HUMAN", authorName: "Alice" }))).toBe(false)
    expect(isThreaDocument(agentBlock({ authorId: `persona_${"x".repeat(70)}`, authorName: "Ariadne" }))).toBe(false)
    expect(isThreaDocument(agentBlock({ authorId: "persona_1", authorName: "" }))).toBe(false)
  })
})

describe("giphyEmbed validation", () => {
  const giphy = (giphyUrl: string): JSONContent => ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "giphyEmbed", attrs: { giphyUrl } }] }],
  })

  it("should reject a giphyEmbed when giphyUrl is not on a *.giphy.com host", () => {
    expect(
      [
        "https://media.giphy.com/media/abc/giphy.gif",
        "https://media.tenor.com/abc.gif",
        "https://giphy.com.evil.example/a.gif",
        "http://media.giphy.com/media/abc/giphy.gif",
      ].map((url) => isThreaDocument(giphy(url)))
    ).toEqual([true, false, false, false])
  })
})

describe("math validation", () => {
  it("keeps an equation's TeX and display flag through validation", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "where " },
            { type: "math", attrs: { tex: "\\sum_{i=1}^{n} i", display: false } },
          ],
        },
      ],
    }
    expect(validateContent(doc) as JSONContent).toEqual(doc)
  })
})

const blockId = (n: number) => `blk_${String(n).padStart(26, "0")}`

describe("block ids and task lists", () => {
  it("should keep block ids, task items and inline attachment display when validating", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { blockId: blockId(1) },
          content: [
            {
              type: "attachmentReference",
              attrs: {
                id: "attach_1",
                filename: "a.png",
                mimeType: "image/png",
                sizeBytes: 1,
                status: "uploaded",
                display: "inline",
              },
            },
          ],
        },
        {
          type: "taskList",
          attrs: { blockId: blockId(2) },
          content: [
            {
              type: "taskItem",
              attrs: { checked: true },
              content: [
                { type: "paragraph", attrs: { blockId: blockId(3) }, content: [{ type: "text", text: "done" }] },
              ],
            },
          ],
        },
        { type: "heading", attrs: { blockId: blockId(4), level: 2 }, content: [{ type: "text", text: "h" }] },
      ],
    }
    expect(validateContent(doc) as JSONContent).toEqual(doc)
  })
})
