import { describe, expect, it } from "vitest"
import { Editor, type Content } from "@tiptap/core"
import { GapCursor } from "@tiptap/pm/gapcursor"
import type { ResolvedPos } from "@tiptap/pm/model"
import type { JSONContent } from "@tiptap/react"
import { privateQuoteAttrs } from "@threahq/prosemirror"
import { createEditorExtensions } from "./editor-extensions"
import { drawNodesWithoutReact } from "@/test/static-node-views"
import { serializeToMarkdown } from "./editor-markdown"

function isValidGapCursorPosition($pos: ResolvedPos): boolean {
  const gapCursor = GapCursor as typeof GapCursor & {
    valid?: (position: ResolvedPos) => boolean
  }

  return gapCursor.valid?.($pos) ?? false
}

function createQuoteReplyNode(): JSONContent {
  return {
    type: "quoteReply",
    attrs: {
      messageId: "msg_123",
      streamId: "stream_123",
      authorName: "Ariadne",
      authorId: "user_123",
      actorType: "user",
      snippet: "The vibes are immaculate",
      version: null,
      range: null,
      private: false,
      blockId: null,
    },
  }
}

function createQuoteReplyEditor(content: Content = { type: "doc", content: [createQuoteReplyNode()] }) {
  const element = document.createElement("div")
  document.body.append(element)

  const editor = new Editor({
    element,
    extensions: createEditorExtensions({ placeholder: "Type a message..." }),
    content,
  })
  drawNodesWithoutReact(editor)

  editor.view.hasFocus = () => true

  editor.on("destroy", () => {
    element.remove()
  })

  return editor
}

function setGapCursor(editor: Editor, pos: number) {
  const $pos = editor.state.doc.resolve(pos)

  expect(isValidGapCursorPosition($pos)).toBe(true)
  editor.view.dispatch(editor.state.tr.setSelection(new GapCursor($pos)))
}

function pressKey(editor: Editor, key: string, options: Partial<KeyboardEventInit> = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...options,
  })
  let handled = false

  editor.view.someProp("handleKeyDown", (handleKeyDown) => {
    if (handleKeyDown(editor.view, event)) {
      handled = true
      return true
    }
    return false
  })

  return handled
}

function insertText(editor: Editor, text: string) {
  let handled = false

  editor.view.someProp("handleTextInput", (handleTextInput) => {
    if (
      handleTextInput(editor.view, editor.state.selection.from, editor.state.selection.to, text, () => editor.state.tr)
    ) {
      handled = true
      return true
    }
    return false
  })

  return handled
}

function clickQuote(editor: Editor, clientX: number) {
  const quoteNode = editor.state.doc.firstChild
  const quoteElement = editor.view.dom.querySelector('[data-type="quote-reply"]') as HTMLElement | null

  expect(quoteNode).not.toBeNull()
  expect(quoteElement).not.toBeNull()

  Object.defineProperty(quoteElement!, "getBoundingClientRect", {
    configurable: true,
    value: () =>
      ({
        left: 0,
        right: 100,
        width: 100,
        top: 0,
        bottom: 40,
        height: 40,
        x: 0,
        y: 0,
        toJSON() {
          return this
        },
      }) satisfies DOMRect,
  })

  const event = new MouseEvent("click", {
    clientX,
    bubbles: true,
    cancelable: true,
    button: 0,
  })
  Object.defineProperty(event, "target", {
    configurable: true,
    value: quoteElement,
  })

  let handled = false

  editor.view.someProp("handleClickOn", (handleClickOn) => {
    if (handleClickOn(editor.view, 0, quoteNode!, 0, event, true)) {
      handled = true
      return true
    }
    return false
  })

  return handled
}

describe("quote reply gap cursor", () => {
  const quoteMarkdown = serializeToMarkdown({ type: "doc", content: [createQuoteReplyNode()] })

  it("inserts typed text into a new paragraph before a lone quote reply", () => {
    const editor = createQuoteReplyEditor()

    setGapCursor(editor, 0)

    expect(insertText(editor, "Before")).toBe(true)
    expect(serializeToMarkdown(editor.getJSON())).toBe(`Before\n\n${quoteMarkdown}`)

    editor.destroy()
  })

  it("adds exactly one paragraph before a lone quote reply on Enter", () => {
    const editor = createQuoteReplyEditor()

    setGapCursor(editor, 0)

    expect(pressKey(editor, "Enter")).toBe(true)
    expect(editor.getJSON()).toEqual({
      type: "doc",
      content: [{ type: "paragraph", attrs: { blockId: null } }, createQuoteReplyNode()],
    })

    editor.destroy()
  })

  it("moves from the after-quote gap cursor to the before-quote gap cursor with ArrowLeft", () => {
    const editor = createQuoteReplyEditor()

    setGapCursor(editor, editor.state.doc.content.size)

    expect(pressKey(editor, "ArrowLeft")).toBe(true)
    expect(editor.state.selection instanceof GapCursor).toBe(true)
    expect(editor.state.selection.from).toBe(0)

    expect(insertText(editor, "Before")).toBe(true)
    expect(serializeToMarkdown(editor.getJSON())).toBe(`Before\n\n${quoteMarkdown}`)

    editor.destroy()
  })

  it("tapping the left half of a quote reply moves the cursor before the quote", () => {
    const editor = createQuoteReplyEditor()

    expect(clickQuote(editor, 10)).toBe(true)
    expect(editor.state.selection instanceof GapCursor).toBe(true)
    expect(editor.state.selection.from).toBe(0)

    expect(insertText(editor, "Before")).toBe(true)
    expect(serializeToMarkdown(editor.getJSON())).toBe(`Before\n\n${quoteMarkdown}`)

    editor.destroy()
  })

  it("round-trips the pin through the HTML clipboard so a copied quote stays pinned", () => {
    const pinned: JSONContent = {
      type: "quoteReply",
      attrs: { ...createQuoteReplyNode().attrs, version: 7, range: { from: 4, to: 19 } },
    }
    const source = createQuoteReplyEditor({ type: "doc", content: [pinned] })
    const html = source.getHTML()
    source.destroy()

    const pasted = createQuoteReplyEditor(html)
    const [node] = pasted.getJSON().content ?? []

    expect(node?.attrs).toMatchObject({ version: 7, range: { from: 4, to: 19 } })
    pasted.destroy()
  })
})

describe("private quote reply", () => {
  it("should keep a private quote private through an edit when the server sent it as ids alone", () => {
    const privateQuote: JSONContent = {
      type: "quoteReply",
      attrs: privateQuoteAttrs({ streamId: "stream_123", messageId: "msg_123" }),
    }
    const editor = createQuoteReplyEditor({ type: "doc", content: [privateQuote] })

    expect({
      json: editor.getJSON().content?.[0],
      markdown: serializeToMarkdown(editor.getJSON()),
    }).toEqual({
      json: { ...privateQuote, attrs: { ...privateQuote.attrs, blockId: null } },
      markdown: "> — [Private quote](quote:stream_123/msg_123?private=1)",
    })
    editor.destroy()
  })
})
