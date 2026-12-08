import { describe, expect, it } from "bun:test"
import type { JSONContent } from "@threahq/types"

import { resolveSelectionRange } from "./selection-range"
import { sliceContent } from "./slice"

const mention: JSONContent = { type: "mention", attrs: { id: "usr_1", slug: "alice", mentionType: "user" } }

const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content }],
})

const text = (value: string, ...marks: string[]): JSONContent =>
  marks.length > 0
    ? { type: "text", text: value, marks: marks.map((type) => ({ type })) }
    : { type: "text", text: value }

describe("resolveSelectionRange", () => {
  it("locates a word sequence inside a paragraph", () => {
    const doc = paragraph(text("The quick brown fox"))
    expect(resolveSelectionRange(doc, { text: "quick brown" })).toEqual({ from: 5, to: 16 })
  })

  it("locates a word that marks split across text nodes", () => {
    const doc = paragraph(text("Hel"), text("lo", "bold"), text(" world"))
    const range = resolveSelectionRange(doc, { text: "Hello world" })
    expect(range).toEqual({ from: 1, to: 12 })
    expect(sliceContent(doc, range!.from, range!.to)).toEqual(doc)
  })

  it("consumes a mention's rendered label between two words", () => {
    const doc = paragraph(text("hi "), mention, text(" there"))
    expect(resolveSelectionRange(doc, { text: "hi @alice there" })).toEqual({ from: 1, to: 11 })
  })

  it("spans paragraphs when the selection crosses a block boundary", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [text("first line")] },
        { type: "paragraph", content: [text("second line")] },
      ],
    }
    expect(resolveSelectionRange(doc, { text: "line second" })).toEqual({ from: 7, to: 19 })
  })

  it("picks the repeat closest to the prefix text's word count", () => {
    const doc = paragraph(text("foo bar baz foo bar"))
    expect(resolveSelectionRange(doc, { text: "foo bar" })).toEqual({ from: 1, to: 8 })
    expect(resolveSelectionRange(doc, { text: "foo bar", prefixText: "foo bar baz " })).toEqual({ from: 13, to: 20 })
  })

  it("returns null when the selection has no words or matches nothing", () => {
    const doc = paragraph(text("Hello world"))
    expect(resolveSelectionRange(doc, { text: "   " })).toBeNull()
    expect(resolveSelectionRange(doc, { text: "goodbye" })).toBeNull()
    expect(resolveSelectionRange({ type: "doc", content: [] }, { text: "anything" })).toBeNull()
  })
})
