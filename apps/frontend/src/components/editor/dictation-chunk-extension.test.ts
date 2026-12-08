import { afterEach, describe, expect, it } from "vitest"
import { Editor } from "@tiptap/core"
import type { JSONContent } from "@tiptap/react"
import { createEditorExtensions } from "./editor-extensions"

const paragraph = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", attrs: { blockId: null }, ...(text ? { content: [{ type: "text", text }] } : {}) }],
})
const list: JSONContent = {
  type: "doc",
  content: [
    {
      type: "bulletList",
      attrs: { blockId: null },
      content: ["one", "two"].map((text) => ({
        type: "listItem",
        content: [{ type: "paragraph", attrs: { blockId: null }, content: [{ type: "text", text }] }],
      })),
    },
  ],
}

function make(content: JSONContent = paragraph("before after")) {
  const element = document.createElement("div")
  document.body.append(element)
  const editor = new Editor({ element, extensions: createEditorExtensions({ placeholder: "" }), content })
  editor.on("destroy", () => element.remove())
  return editor
}

let editor: Editor
afterEach(() => editor?.destroy())

describe("structured dictation chunks", () => {
  it("replaces the selection and inserts a naturally spaced inline paragraph", () => {
    editor = make()
    editor.commands.setTextSelection({ from: 8, to: 13 })
    expect(editor.commands.insertDictationChunk({ chunkId: "take", contentJson: paragraph("hello") })).toBe(true)
    expect(editor.getText()).toBe("before hello")
  })

  it("preserves boundary spacing across cumulative insertion, replacement, and toggles", () => {
    editor = make(paragraph("Typed"))
    editor.commands.setTextSelection(6)
    editor.commands.insertDictationChunk({ chunkId: "take", contentJson: paragraph("hello") })
    editor.commands.insertDictationChunk({ chunkId: "take", contentJson: paragraph("world") })
    expect(editor.getText()).toBe("Typed hello world")

    editor.commands.replaceDictationChunk({ chunkId: "take", contentJson: paragraph("hello polished world") })
    expect(editor.getText()).toBe("Typed hello polished world")
    editor.commands.replaceDictationChunk({ chunkId: "take", contentJson: paragraph("hello world") })
    expect(editor.getText()).toBe("Typed hello world")
  })

  it("round-trips exact raw and polished JSON including marks", () => {
    const raw: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", attrs: { blockId: null }, content: [{ type: "text", text: "raw" }] }],
    }
    const polished: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { blockId: null },
          content: [{ type: "text", marks: [{ type: "bold" }], text: "polished" }],
        },
      ],
    }
    editor = make(paragraph(""))
    editor.commands.insertDictationChunk({ chunkId: "take", contentJson: raw })
    editor.commands.replaceDictationChunk({ chunkId: "take", contentJson: polished })
    expect(editor.getJSON()).toEqual(polished)
    editor.commands.replaceDictationChunk({ chunkId: "take", contentJson: raw })
    expect(editor.getJSON()).toEqual(raw)
  })

  it("inserts after a tracked chunk independent of the moved caret and hard-joins scalar splits", () => {
    editor = make(paragraph("typed"))
    editor.commands.setTextSelection(6)
    editor.commands.insertDictationChunk({ chunkId: "a", contentJson: paragraph("hel") })
    editor.commands.setTextSelection(1)
    editor.commands.insertDictationChunk({
      chunkId: "b",
      afterChunkId: "a",
      joinPrevious: true,
      contentJson: paragraph("lo"),
    })
    expect(editor.getText()).toBe("typed hello")
  })

  it("atomically collapses two adjacent chunks and tracks the result", () => {
    editor = make(paragraph(""))
    editor.commands.insertDictationChunk({ chunkId: "a", contentJson: paragraph("one") })
    editor.commands.insertDictationChunk({ chunkId: "b", afterChunkId: "a", contentJson: paragraph("two") })
    let status = ""
    expect(
      editor.commands.replaceDictationChunks({
        sources: [
          { chunkId: "a", throughRevision: 1 },
          { chunkId: "b", throughRevision: 2 },
        ],
        resultChunkId: "ab",
        contentJson: paragraph("combined"),
        onResult: (result) => (status = result),
      })
    ).toBe(true)
    expect({ status, text: editor.getText() }).toEqual({ status: "applied", text: "combined" })
    expect(editor.commands.replaceDictationChunk({ chunkId: "ab", contentJson: paragraph("toggle") })).toBe(true)
    expect(editor.getText()).toBe("toggle")
  })

  it("rejects reversed, missing, duplicate, and invalid replacements without partial content changes", () => {
    editor = make(paragraph(""))
    editor.commands.insertDictationChunk({ chunkId: "a", contentJson: paragraph("one") })
    editor.commands.insertDictationChunk({ chunkId: "b", afterChunkId: "a", contentJson: paragraph("two") })
    const before = editor.getJSON()
    const attempt = (sources: Array<{ chunkId: string; throughRevision: number }>, contentJson = paragraph("bad")) => {
      let status = ""
      editor.commands.replaceDictationChunks({
        sources,
        resultChunkId: "result",
        contentJson,
        onResult: (s) => (status = s),
      })
      return status
    }
    expect(
      attempt([
        { chunkId: "b", throughRevision: 2 },
        { chunkId: "a", throughRevision: 1 },
      ])
    ).toBe("non_contiguous")
    expect(attempt([{ chunkId: "missing", throughRevision: 1 }])).toBe("missing")
    expect(
      attempt([
        { chunkId: "a", throughRevision: 1 },
        { chunkId: "a", throughRevision: 1 },
      ])
    ).toBe("invalid")
    expect(attempt([{ chunkId: "a", throughRevision: 1 }], { type: "nope" })).toBe("invalid")
    expect(editor.getJSON()).toEqual(before)
  })

  it("rejects result collisions and intervening user content without partial mutation", () => {
    editor = make(paragraph(""))
    editor.commands.insertDictationChunk({ chunkId: "a", contentJson: paragraph("one") })
    editor.commands.insertDictationChunk({ chunkId: "b", afterChunkId: "a", contentJson: paragraph("two") })
    editor.commands.insertDictationChunk({ chunkId: "independent", afterChunkId: "b", contentJson: paragraph("three") })
    const beforeCollision = editor.getJSON()
    let status = ""
    editor.commands.replaceDictationChunks({
      sources: [{ chunkId: "a", throughRevision: 1 }],
      resultChunkId: "independent",
      contentJson: paragraph("bad"),
      onResult: (result) => (status = result),
    })
    expect({ status, doc: editor.getJSON() }).toEqual({ status: "invalid", doc: beforeCollision })

    editor.commands.setTextSelection(5)
    editor.commands.insertContent("USER")
    const edited = editor.getJSON()
    editor.commands.replaceDictationChunks({
      sources: [
        { chunkId: "a", throughRevision: 1 },
        { chunkId: "b", throughRevision: 2 },
      ],
      resultChunkId: "ab",
      contentJson: paragraph("combined"),
      onResult: (result) => (status = result),
    })
    expect({ status, doc: editor.getJSON() }).toEqual({ status: "locked", doc: edited })
  })

  it("maps adjacent edits but tombstones a chunk after an inside edit", () => {
    editor = make(paragraph("typed"))
    editor.commands.setTextSelection(6)
    editor.commands.insertDictationChunk({ chunkId: "take", contentJson: paragraph("hello") })
    editor.commands.setTextSelection(1)
    editor.commands.insertContent("X")
    expect(editor.commands.replaceDictationChunk({ chunkId: "take", contentJson: paragraph("hello world") })).toBe(true)
    const beforeEdit = editor.getText()
    editor.commands.setTextSelection(9)
    editor.commands.insertContent("E")
    const edited = editor.getText()
    expect(editor.commands.replaceDictationChunk({ chunkId: "take", contentJson: list })).toBe(false)
    expect(editor.commands.insertDictationChunk({ chunkId: "take", contentJson: paragraph("continued") })).toBe(true)
    expect(editor.commands.insertDictationChunk({ chunkId: "take", contentJson: paragraph("again") })).toBe(true)
    expect(editor.getText()).not.toBe(beforeEdit)
    expect(editor.getText()).toBe(`${edited} continued again`)
    expect(editor.commands.replaceDictationChunk({ chunkId: "take", contentJson: paragraph("overwrite") })).toBe(false)
  })
})
