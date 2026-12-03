import { afterEach, describe, expect, it } from "vitest"
import { Editor } from "@tiptap/core"
import { createEditorExtensions } from "./editor-extensions"
import { EMOJI_GLYPH_CLASS } from "./emoji-glyph-extension"

let editor: Editor | null = null

afterEach(() => {
  editor?.destroy()
  editor = null
})

function glyphs(html: string): string[] {
  editor?.destroy()
  const element = document.createElement("div")
  editor = new Editor({ element, extensions: createEditorExtensions({ placeholder: "" }), content: html })
  return Array.from(element.querySelectorAll(`[class="${EMOJI_GLYPH_CLASS}"]`), (span) => span.textContent ?? "")
}

describe("EmojiGlyphExtension", () => {
  it("wraps each run of emoji in prose, and leaves code alone", () => {
    expect({
      mixed: glyphs("<p>🎉🔥 shipped 👍🏽 ok 🇸🇪</p>"),
      code: glyphs("<p><code>🎉</code> 🔥</p><pre><code>👍</code></pre>"),
      none: glyphs("<p>plain text 123</p>"),
    }).toEqual({ mixed: ["🎉🔥", "👍🏽", "🇸🇪"], code: ["🔥"], none: [] })
  })

  it("follows edits", () => {
    glyphs("<p>hi</p>")
    editor!.commands.insertContentAt(editor!.state.doc.content.size - 1, " 🚀")
    expect(
      Array.from(editor!.view.dom.querySelectorAll(`[class="${EMOJI_GLYPH_CLASS}"]`), (s) => s.textContent)
    ).toEqual(["🚀"])
  })
})
