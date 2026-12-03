import { describe, expect, it } from "vitest"
import { getThreaSchema } from "@threahq/prosemirror/schema"
import type { JSONContent } from "@threahq/types"
import { mediaLineBreakDecorations, mediaRowColumns, mediaRowDecorations } from "./media-rows-extension"

function reference(id: string, mimeType: string, display: "inline" | "pill" = "inline"): JSONContent {
  return {
    type: "attachmentReference",
    attrs: {
      id,
      filename: `${id}.bin`,
      mimeType,
      sizeBytes: 1,
      status: "uploaded",
      imageIndex: null,
      error: null,
      display,
    },
  }
}

const space: JSONContent = { type: "text", text: " " }

/** The row width each attachment in the doc gets, keyed by attachment id. */
function columnsById(content: JSONContent[]): Record<string, number | null> {
  const doc = getThreaSchema().nodeFromJSON({ type: "doc", content })
  const decorations = mediaRowDecorations(doc)
  const result: Record<string, number | null> = {}
  doc.descendants((node, pos) => {
    if (node.type.name !== "attachmentReference") return
    result[node.attrs.id as string] = mediaRowColumns(decorations.find(pos, pos + node.nodeSize))
  })
  return result
}

/** The sides on which a line break separates each attachment from text, keyed by attachment id. */
function breaksById(content: JSONContent[]): Record<string, { before: boolean; after: boolean }> {
  const doc = getThreaSchema().nodeFromJSON({ type: "doc", content })
  const breaks = mediaLineBreakDecorations(doc).find()
  const result: Record<string, { before: boolean; after: boolean }> = {}
  doc.descendants((node, pos) => {
    if (node.type.name !== "attachmentReference") return
    const sides = breaks.filter((b) => b.from === pos).map((b) => b.spec.mediaBreak)
    result[node.attrs.id as string] = { before: sides.includes("before"), after: sides.includes("after") }
  })
  return result
}

const text = (value: string): JSONContent => ({ type: "text", text: value })
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content })

describe("mediaRowDecorations", () => {
  it("should share a row between media separated by spaces and end it at text or a chip", () => {
    expect(
      columnsById([
        {
          type: "paragraph",
          content: [
            reference("a", "image/png"),
            space,
            reference("b", "video/mp4"),
            { type: "text", text: " caption " },
            reference("c", "image/png"),
            space,
            reference("d", "image/png", "pill"),
            space,
            reference("e", "application/pdf"),
          ],
        },
      ])
    ).toEqual({ a: 2, b: 2, c: 1, d: null, e: null })
  })

  it("should break a long run into rows of three", () => {
    const run = ["a", "b", "c", "d", "e"].flatMap((id) => [reference(id, "image/png"), space])
    expect(columnsById([{ type: "paragraph", content: run }])).toEqual({ a: 3, b: 3, c: 3, d: 2, e: 2 })
  })

  it("should lay out media inside a table cell against that cell", () => {
    const cell = (content: JSONContent[]): JSONContent => ({
      type: "tableCell",
      content: [{ type: "paragraph", content }],
    })
    expect(
      columnsById([
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [cell([reference("a", "image/png")]), cell([reference("b", "image/png")])],
            },
          ],
        },
      ])
    ).toEqual({ a: 1, b: 1 })
  })
})

describe("mediaLineBreakDecorations", () => {
  it("should break the line where text meets a run of images, and nowhere inside the run", () => {
    expect(
      breaksById([
        paragraph(
          text("before "),
          reference("a", "image/png"),
          space,
          reference("b", "image/png"),
          text(" after"),
          { type: "hardBreak" },
          reference("c", "image/png")
        ),
        paragraph(reference("d", "image/png")),
      ])
    ).toEqual({
      a: { before: true, after: false },
      b: { before: false, after: true },
      c: { before: false, after: false },
      d: { before: false, after: false },
    })
  })

  it("should leave pills, files and images in table cells inline with text", () => {
    const cell: JSONContent = {
      type: "tableCell",
      content: [paragraph(text("see "), reference("c", "image/png"), text(" here"))],
    }
    expect(
      breaksById([
        paragraph(text("a "), reference("a", "image/png", "pill"), text(" b "), reference("b", "application/pdf")),
        { type: "table", content: [{ type: "tableRow", content: [cell] }] },
      ])
    ).toEqual({
      a: { before: false, after: false },
      b: { before: false, after: false },
      c: { before: false, after: false },
    })
  })
})
