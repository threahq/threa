import { describe, it, expect } from "vitest"
import { Editor } from "@tiptap/core"
import { createEditorExtensions } from "./editor-extensions"
import { parseMarkdown, serializeToMarkdown } from "./editor-markdown"
import { EditorBehaviors, indentSelection, handleLinkToolbarAction } from "./editor-behaviors"

function createTestEditor(markdown: string) {
  const element = document.createElement("div")
  document.body.append(element)

  const editor = new Editor({
    element,
    extensions: createEditorExtensions({ placeholder: "Type a message..." }),
    content: parseMarkdown(
      markdown,
      () => "user",
      () => null
    ),
  })

  editor.on("destroy", () => {
    element.remove()
  })

  return editor
}

function selectAll(editor: Editor) {
  editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size })
}

function createBehaviorEditor(markdown: string) {
  const element = document.createElement("div")
  document.body.append(element)

  const editor = new Editor({
    element,
    extensions: [
      ...createEditorExtensions({ placeholder: "Type a message..." }),
      EditorBehaviors.configure({
        sendModeRef: { current: "enter" },
        onSubmitRef: { current: () => {} },
      }),
    ],
    content: parseMarkdown(
      markdown,
      () => "user",
      () => null
    ),
  })

  editor.view.hasFocus = () => true

  editor.on("destroy", () => {
    element.remove()
  })

  return editor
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

function pressArrowKey(editor: Editor, direction: "left" | "right") {
  const handled = pressKey(editor, direction === "right" ? "ArrowRight" : "ArrowLeft")

  if (handled) {
    return true
  }

  const { from, empty } = editor.state.selection
  if (!empty) {
    return false
  }

  const target = direction === "right" ? Math.min(from + 1, editor.state.doc.content.size) : Math.max(from - 1, 1)

  if (target !== from) {
    editor.commands.setTextSelection(target)
  }

  return false
}

function insertCaret(text: string, offset: number) {
  return `${text.slice(0, offset)}|${text.slice(offset)}`
}

function getInlineCodeNavigationSnapshot(editor: Editor) {
  const segments: Array<{
    end: number
    isCode: boolean
    start: number
    text: string
  }> = []

  editor.state.doc.descendants((node, pos) => {
    if (!node.isText || !node.text) {
      return
    }

    segments.push({
      text: node.text,
      start: pos,
      end: pos + node.text.length,
      isCode: node.marks.some((mark) => mark.type.name === "code"),
    })
  })

  const codeSegments = segments.filter((segment) => segment.isCode)
  if (codeSegments.length !== 1) {
    throw new Error(`Expected exactly one inline code segment, got ${codeSegments.length}`)
  }

  const codeSegment = codeSegments[0]
  const beforeSegments = segments.filter((segment) => segment.end <= codeSegment.start)
  const afterSegments = segments.filter((segment) => segment.start >= codeSegment.end)
  const beforeText = beforeSegments.map((segment) => segment.text).join("")
  const codeText = codeSegment.text
  const afterText = afterSegments.map((segment) => segment.text).join("")
  const cursorPos = editor.state.selection.from
  const insideCode = (editor.state.storedMarks ?? editor.state.selection.$from.marks()).some(
    (mark) => mark.type.name === "code"
  )

  const plainOffsetForSegments = (
    targetSegments: Array<{
      end: number
      start: number
      text: string
    }>,
    pos: number
  ) => {
    let offset = 0

    for (const segment of targetSegments) {
      if (pos < segment.start) {
        return offset
      }

      if (pos <= segment.end) {
        return offset + (pos - segment.start)
      }

      offset += segment.text.length
    }

    return offset
  }

  if (cursorPos < codeSegment.start || (cursorPos === codeSegment.start && !insideCode)) {
    return insertCaret(`${beforeText}[${codeText}]${afterText}`, plainOffsetForSegments(beforeSegments, cursorPos))
  }

  if (cursorPos > codeSegment.end || (cursorPos === codeSegment.end && !insideCode)) {
    return insertCaret(
      `${beforeText}[${codeText}]${afterText}`,
      beforeText.length + codeText.length + 2 + plainOffsetForSegments(afterSegments, cursorPos)
    )
  }

  return `${beforeText}[${insertCaret(codeText, cursorPos - codeSegment.start)}]${afterText}`
}

const inlineCodeNavigationStates = [
  "|a [code] b",
  "a| [code] b",
  "a |[code] b",
  "a [|code] b",
  "a [c|ode] b",
  "a [co|de] b",
  "a [cod|e] b",
  "a [code|] b",
  "a [code]| b",
  "a [code] |b",
  "a [code] b|",
] as const

function createInlineCodeNavigationEditor() {
  return createBehaviorEditor("a `code` b")
}

describe("editor-behaviors indentation commands", () => {
  it("indents selected text blocks", () => {
    const editor = createTestEditor("line 1\n\nline 2")

    selectAll(editor)
    indentSelection(editor)

    expect(serializeToMarkdown(editor.getJSON())).toBe("\tline 1\n\n\tline 2")
    editor.destroy()
  })

  it("traps Shift+Tab even when a top-level list item cannot be dedented further", () => {
    const editor = createBehaviorEditor("- item")
    const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })
    let handled = false

    editor.commands.focus("start")
    editor.view.someProp("handleKeyDown", (handleKeyDown) => {
      if (handleKeyDown(editor.view, event)) {
        handled = true
        return true
      }
      return false
    })

    expect(handled).toBe(true)
    editor.destroy()
  })

  it("exits inline code at the end without inserting whitespace", () => {
    const editor = createBehaviorEditor("`code`")

    editor.commands.focus("end")

    expect(editor.isActive("code")).toBe(true)
    expect(pressKey(editor, "ArrowRight")).toBe(true)
    expect(editor.isActive("code")).toBe(false)

    editor.commands.insertContent("x")

    expect(serializeToMarkdown(editor.getJSON())).toBe("`code`x")
    editor.destroy()
  })

  it("re-enters inline code at the end boundary with ArrowLeft", () => {
    const editor = createBehaviorEditor("`code`")

    editor.commands.focus("end")
    pressKey(editor, "ArrowRight")

    expect(editor.isActive("code")).toBe(false)
    expect(pressKey(editor, "ArrowLeft")).toBe(true)
    expect(editor.isActive("code")).toBe(true)

    editor.commands.insertContent("x")

    expect(serializeToMarkdown(editor.getJSON())).toBe("`codex`")
    editor.destroy()
  })

  it("walks every caret location from left to right through inline code with surrounding text", () => {
    const editor = createInlineCodeNavigationEditor()

    editor.commands.focus("start")

    expect(getInlineCodeNavigationSnapshot(editor)).toBe(inlineCodeNavigationStates[0])

    for (let index = 1; index < inlineCodeNavigationStates.length; index += 1) {
      pressArrowKey(editor, "right")
      expect(getInlineCodeNavigationSnapshot(editor)).toBe(inlineCodeNavigationStates[index])
    }

    editor.destroy()
  })

  it("treats link boundaries as outside by default", () => {
    const editor = createBehaviorEditor("[link](https://example.com)")

    editor.commands.focus("end")

    expect(editor.isActive("link")).toBe(false)
    expect(pressKey(editor, "ArrowLeft")).toBe(false)

    editor.commands.insertContent("s")

    expect(serializeToMarkdown(editor.getJSON())).toBe("[link](https://example.com)s")
    editor.destroy()
  })

  it("extends link text when typing inside an existing link", () => {
    const editor = createBehaviorEditor("[lnk](https://example.com)")

    editor.commands.setTextSelection(2)
    editor.commands.insertContent("i")

    expect(serializeToMarkdown(editor.getJSON())).toBe("[link](https://example.com)")
    editor.destroy()
  })

  it("exits link styling from the toolbar without unlinking existing text", () => {
    const editor = createBehaviorEditor("[code](https://example.com)")
    const onOpenChange = () => {
      throw new Error("link popover should not open when exiting link styling")
    }

    editor.commands.setTextSelection(3)

    expect(editor.isActive("link")).toBe(true)
    expect(handleLinkToolbarAction(editor, false, onOpenChange)).toBe("exited")
    expect(editor.isActive("link")).toBe(false)

    editor.commands.insertContent("X")

    expect(serializeToMarkdown(editor.getJSON())).toBe("[co](https://example.com)X[de](https://example.com)")
    editor.destroy()
  })
})

describe("editor-behaviors Backspace at heading start", () => {
  it("should turn the heading into a paragraph when the caret is at the start of the first block", () => {
    const editor = createBehaviorEditor("# Title\n\nbody")
    editor.commands.setTextSelection(1)

    expect(pressKey(editor, "Backspace")).toBe(true)

    expect(serializeToMarkdown(editor.getJSON())).toBe("Title\n\nbody")
    editor.destroy()
  })

  it("should turn the heading into a paragraph in place when a block precedes it", () => {
    const editor = createBehaviorEditor("intro\n\n## Section")
    const headingStart = editor.state.doc.firstChild!.nodeSize + 1
    editor.commands.setTextSelection(headingStart)

    pressKey(editor, "Backspace")

    expect(serializeToMarkdown(editor.getJSON())).toBe("intro\n\nSection")
    editor.destroy()
  })

  it("should still join a paragraph backward when the caret is at its start", () => {
    const editor = createBehaviorEditor("# Title\n\nbody")
    editor.commands.setTextSelection(editor.state.doc.firstChild!.nodeSize + 1)

    pressKey(editor, "Backspace")

    expect(serializeToMarkdown(editor.getJSON())).toBe("# Titlebody")
    editor.destroy()
  })

  it("should leave an empty paragraph when Backspace follows the code block input rule", () => {
    const editor = createBehaviorEditor("")
    editor.commands.setTextSelection(1)
    for (const char of "``` ") {
      const { from, to } = editor.state.selection
      const insert = () => editor.state.tr.insertText(char, from, to)
      const handled = editor.view.someProp("handleTextInput", (handle) => handle(editor.view, from, to, char, insert))
      if (!handled) editor.view.dispatch(insert())
    }
    expect(editor.state.doc.firstChild!.type.name).toBe("codeBlock")

    pressKey(editor, "Backspace")

    expect(editor.getJSON().content).toEqual([{ type: "paragraph", attrs: { blockId: null } }])
    editor.destroy()
  })
})
