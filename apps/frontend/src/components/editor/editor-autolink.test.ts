import { afterEach, describe, expect, it } from "vitest"
import { Editor } from "@tiptap/core"
import { createEditorExtensions } from "./editor-extensions"
import { serializeToMarkdown } from "./editor-markdown"

const openEditors: Editor[] = []

afterEach(() => {
  while (openEditors.length > 0) openEditors.pop()?.destroy()
})

function createTestEditor(): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: createEditorExtensions({ placeholder: "Type a message..." }),
  })
  openEditors.push(editor)
  return editor
}

function typeText(editor: Editor, text: string): void {
  for (const char of text) {
    const { from, to } = editor.state.selection
    const handled = editor.view.someProp("handleTextInput", (handler) =>
      handler(editor.view, from, to, char, () => editor.state.tr.insertText(char, from, to))
    )
    if (!handled) editor.view.dispatch(editor.state.tr.insertText(char, from, to))
  }
}

describe("editor autolink", () => {
  it.each([
    ["see https://example.com/a now", "see [https://example.com/a](https://example.com/a) now"],
    ["see www.example.com now", "see [www.example.com](http://www.example.com) now"],
    ["ping someone@example.com now", "ping [someone@example.com](mailto:someone@example.com) now"],
  ])("links text written as a URL: %s", (typed, markdown) => {
    const editor = createTestEditor()
    typeText(editor, typed)
    expect(serializeToMarkdown(editor.getJSON())).toBe(markdown)
  })

  it.each(["read CLAUDE.md now", "open example.com now", "follow medium.com/@someone now"])(
    "leaves URL-like words as text: %s",
    (typed) => {
      const editor = createTestEditor()
      typeText(editor, typed)
      expect(serializeToMarkdown(editor.getJSON())).toBe(typed)
    }
  )
})
