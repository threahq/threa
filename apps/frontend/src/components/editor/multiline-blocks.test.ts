import { describe, expect, it } from "vitest"
import { Editor } from "@tiptap/core"
import type { JSONContent } from "@tiptap/react"
import type { BlockExitMode } from "@threahq/types"
import { createEditorExtensions } from "./editor-extensions"
import { EditorBehaviors } from "./editor-behaviors"
import { serializeToMarkdown, parseMarkdown } from "./editor-markdown"
import { NodeSelection } from "@tiptap/pm/state"
import {
  deleteAdjacentInlineAtom,
  handleBeforeInputAtomDelete,
  handleBeforeInputGraphemeDelete,
  handleBeforeInputKeyboardPaste,
  handleBeforeInputNewline,
  insertPastedText,
  toggleMultilineBlock,
} from "./multiline-blocks"

function createTestEditor(content: string | JSONContent, blockExitMode?: BlockExitMode) {
  const extensions = createEditorExtensions({
    placeholder: "Type a message...",
    mentionSuggestion: {
      items: () => [],
      render: () => ({ onStart: () => {}, onUpdate: () => {}, onExit: () => {}, onKeyDown: () => false }),
    },
    channelSuggestion: {
      items: () => [],
      render: () => ({ onStart: () => {}, onUpdate: () => {}, onExit: () => {}, onKeyDown: () => false }),
    },
    emojiSuggestion: {
      items: () => [],
      render: () => ({ onStart: () => {}, onUpdate: () => {}, onExit: () => {}, onKeyDown: () => false }),
    },
    toEmoji: (code) => (code === "rocket" ? "🚀" : null),
  })

  return new Editor({
    element: document.createElement("div"),
    extensions: [
      ...extensions,
      blockExitMode ? EditorBehaviors.configure({ blockExitModeRef: { current: blockExitMode } }) : EditorBehaviors,
    ],
    content:
      typeof content === "string"
        ? parseMarkdown(
            content,
            () => "user",
            () => null
          )
        : content,
  })
}

function findTextPosition(editor: Editor, text: string, occurrence = 1): number {
  let remaining = occurrence
  let found: number | null = null

  editor.state.doc.descendants((node, pos) => {
    if (!node.isText || !node.text) {
      return true
    }

    const index = node.text.indexOf(text)
    if (index === -1) {
      return true
    }

    remaining -= 1
    if (remaining === 0) {
      found = pos + index
      return false
    }

    return true
  })

  if (found === null) {
    throw new Error(`Could not find text: ${text}`)
  }

  return found
}

function setCursor(editor: Editor, text: string, occurrence = 1) {
  const from = findTextPosition(editor, text, occurrence)
  editor.commands.setTextSelection(from)
}

function selectText(editor: Editor, text: string) {
  const from = findTextPosition(editor, text)
  editor.commands.setTextSelection({ from, to: from + text.length })
}

function selectLines(editor: Editor, startText: string, endText: string) {
  const from = findTextPosition(editor, startText)
  const to = findTextPosition(editor, endText) + endText.length
  editor.commands.setTextSelection({ from, to })
}

function makeBeforeInput(inputType: string = "insertParagraph", data: string | null = null) {
  return {
    inputType,
    data,
    prevented: false,
    preventDefault() {
      this.prevented = true
    },
  }
}

describe("multiline block toggles", () => {
  it("wraps selected paragraphs in a single code block", () => {
    const editor = createTestEditor("line 1\n\nline 2\n\nline 3")

    selectLines(editor, "line 1", "line 3")
    toggleMultilineBlock(editor, "codeBlock")

    expect(editor.state.doc).toMatchObject({
      childCount: 1,
      firstChild: { type: { name: "codeBlock" }, textContent: "line 1\nline 2\nline 3" },
    })
    editor.destroy()
  })

  it("unwraps only the current code block line when toggled off below the first line", () => {
    const editor = createTestEditor("```\nline 1\nline 2\nline 3\n```")

    setCursor(editor, "line 2")
    toggleMultilineBlock(editor, "codeBlock")

    expect(serializeToMarkdown(editor.getJSON())).toBe("```\nline 1\n```\n\nline 2\n\n```\nline 3\n```")
    editor.destroy()
  })

  it("unwraps the selected code block lines without removing the rest of the block", () => {
    const editor = createTestEditor("```\nline 1\nline 2\nline 3\n```")

    selectLines(editor, "line 2", "line 3")
    toggleMultilineBlock(editor, "codeBlock")

    expect(serializeToMarkdown(editor.getJSON())).toBe("```\nline 1\n```\n\nline 2\n\nline 3")
    editor.destroy()
  })
})

describe("multiline block paste handling", () => {
  it("keeps pasted multiline text inside a code block", () => {
    const editor = createTestEditor("```\nseed\n```")

    selectText(editor, "seed")
    insertPastedText(
      editor,
      "line 1\nline 2",
      () => "user",
      () => null
    )

    expect(serializeToMarkdown(editor.getJSON())).toBe("```\nline 1\nline 2\n```")
    editor.destroy()
  })

  it("preserves active marks when pasting plain text inside a styled span", () => {
    const editor = createTestEditor("**bold** text")

    setCursor(editor, "d")
    insertPastedText(
      editor,
      "X",
      () => "user",
      () => null
    )

    expect(editor.state.doc.childCount).toBe(1)
    expect(serializeToMarkdown(editor.getJSON())).toBe("**bolXd** text")
    editor.destroy()
  })

  it("reconstructs a sharedMessage block when pasted into an empty editor", () => {
    const editor = createTestEditor("")
    editor.commands.setTextSelection(editor.state.doc.content.size)
    insertPastedText(
      editor,
      "Shared a message from [Ariadne](shared-message:stream_01XYZ/msg_01ABC)",
      () => "user",
      () => null
    )

    expect(editor.getJSON().content?.[0]).toMatchObject({
      type: "sharedMessage",
      attrs: { messageId: "msg_01ABC", streamId: "stream_01XYZ", authorName: "Ariadne" },
    })
    editor.destroy()
  })

  it("reconstructs a GFM table from a markdown paste", () => {
    const editor = createTestEditor("")
    editor.commands.setTextSelection(editor.state.doc.content.size)
    const tableMarkdown = ["| Name | Role |", "| --- | --- |", "| Alice | PM |", "| Bob | Eng |"].join("\n")
    insertPastedText(
      editor,
      tableMarkdown,
      () => "user",
      () => null
    )

    const tableNode = (editor.getJSON().content ?? []).find((b) => b.type === "table")
    expect(tableNode).toBeDefined()
    expect(tableNode?.content).toHaveLength(3)
    expect(serializeToMarkdown(editor.getJSON())).toContain("| Alice | PM |")
    editor.destroy()
  })
})

describe("multiline beforeinput enter handling", () => {
  const blocks = [
    {
      name: "codeBlock",
      markdown: "```\nconst x = 1\n```",
      caretFromEnd: 1,
      exited: [{ type: "codeBlock", content: [{ type: "text", text: "const x = 1" }] }, { type: "paragraph" }],
    },
    {
      name: "blockquote",
      markdown: "> Quote block",
      caretFromEnd: 2,
      exited: [
        { type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", text: "Quote block" }] }] },
        { type: "paragraph" },
      ],
    },
  ]
  const modes = [
    { mode: undefined, when: "by default", presses: 3 },
    { mode: "doubleEnter" as const, when: "in doubleEnter mode", presses: 2 },
  ]

  it.each(blocks.flatMap((block) => modes.map((mode) => ({ ...block, ...mode }))))(
    "leaves a $name on Enter press $presses $when, keeping no empty line inside it",
    ({ name, markdown, caretFromEnd, exited, mode, presses }) => {
      const editor = createTestEditor(markdown, mode)
      editor.commands.setTextSelection(editor.state.doc.content.size - caretFromEnd)

      for (let press = 1; press <= presses; press++) {
        const event = makeBeforeInput("insertParagraph")
        expect(handleBeforeInputNewline(editor, event)).toBe(true)
        expect(event.prevented).toBe(true)
        expect(editor.isActive(name)).toBe(press < presses)
      }
      expect(editor.getJSON().content).toMatchObject(exited)
      editor.destroy()
    }
  )

  it("replaces a selection that starts on an empty quote line instead of leaving the quote", () => {
    const editor = createTestEditor({
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [{ type: "paragraph" }, { type: "paragraph", content: [{ type: "text", text: "selected kept" }] }],
        },
      ],
    })
    editor.commands.setTextSelection({ from: 2, to: findTextPosition(editor, "kept") })

    expect(handleBeforeInputNewline(editor, makeBeforeInput("insertParagraph"))).toBe(true)
    expect(editor.getJSON().content).toMatchObject([
      {
        type: "blockquote",
        content: [{ type: "paragraph" }, { type: "paragraph", content: [{ type: "text", text: "kept" }] }],
      },
    ])
    editor.destroy()
  })

  it("reads Gboard's same-batch autocorrect before splitting, even under ProseMirror's deferred flush", () => {
    const editor = createTestEditor("- Fish and chops")
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    const view = editor.view as unknown as typeof editor.view & { domObserver: { flushSoon: () => void } }

    const textNode = Array.from(view.dom.querySelectorAll("li p"))
      .flatMap((p) => Array.from(p.childNodes))
      .find((node): node is Text => node instanceof Text && node.data === "Fish and chops")
    if (!textNode) throw new Error("text node not found")
    textNode.data = "Fish and Chips"
    view.domObserver.flushSoon()

    const event = makeBeforeInput("insertParagraph")
    expect(handleBeforeInputNewline(editor, event)).toBe(true)
    expect(event.prevented).toBe(true)
    expect(serializeToMarkdown(editor.getJSON())).toBe("- Fish and Chips\n- ")
    editor.destroy()
  })

  it("leaves the native newline alone while composing", () => {
    const editor = createTestEditor("- List items")
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    ;(editor.view as unknown as { input: { composing: boolean } }).input.composing = true

    const event = makeBeforeInput("insertParagraph")
    expect(handleBeforeInputNewline(editor, event)).toBe(false)
    expect(event.prevented).toBe(false)
    expect(serializeToMarkdown(editor.getJSON())).toBe("- List items")
    editor.destroy()
  })

  it("hands Enter to a keydown handler while composing when told to (open popover)", () => {
    const editor = createTestEditor("plain :ups")
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    ;(editor.view as unknown as { input: { composing: boolean } }).input.composing = true
    const seen: KeyboardEvent[] = []
    editor.setOptions({
      editorProps: {
        handleKeyDown: (_view, keydown) => {
          seen.push(keydown)
          return true
        },
      },
    })

    const event = makeBeforeInput("insertParagraph")
    expect(handleBeforeInputNewline(editor, event, { allowDuringComposition: true })).toBe(true)
    expect(event.prevented).toBe(true)
    expect(seen.map((keydown) => [keydown.key, keydown.shiftKey])).toEqual([["Enter", false]])
    expect(serializeToMarkdown(editor.getJSON())).toBe("plain :ups")
    editor.destroy()
  })
})

describe("handleBeforeInputKeyboardPaste (Gboard suggestion-bar paste)", () => {
  it("intercepts multi-char insertText containing markdown chars", () => {
    const editor = createTestEditor("")
    editor.commands.setTextSelection(editor.state.doc.content.size)

    const event = makeBeforeInput("insertText", "**bold text**")
    const handled = handleBeforeInputKeyboardPaste(
      editor,
      event,
      () => "user",
      () => null
    )

    expect(handled).toBe(true)
    expect(event.prevented).toBe(true)
    expect(serializeToMarkdown(editor.getJSON())).toBe("**bold text**")
    editor.destroy()
  })

  it("ignores single-char insertText (normal typing)", () => {
    const editor = createTestEditor("")
    editor.commands.setTextSelection(editor.state.doc.content.size)

    const event = makeBeforeInput("insertText", "x")
    const handled = handleBeforeInputKeyboardPaste(
      editor,
      event,
      () => "user",
      () => null
    )

    expect(handled).toBe(false)
    expect(event.prevented).toBe(false)
    editor.destroy()
  })

  it("falls through inside code blocks so plain text flows verbatim", () => {
    const editor = createTestEditor("```\nseed\n```")
    setCursor(editor, "seed")

    const event = makeBeforeInput("insertText", "**bold**")
    const handled = handleBeforeInputKeyboardPaste(
      editor,
      event,
      () => "user",
      () => null
    )

    expect(handled).toBe(false)
    expect(event.prevented).toBe(false)
    editor.destroy()
  })

  it("reads the payload from dataTransfer when data is null (Android large IME payloads)", () => {
    const editor = createTestEditor("")
    editor.commands.setTextSelection(editor.state.doc.content.size)

    const event = {
      inputType: "insertText",
      data: null,
      dataTransfer: { getData: (format: string) => (format === "text/plain" ? "line 1\nline 2" : "") },
      prevented: false,
      preventDefault() {
        this.prevented = true
      },
    }
    const handled = handleBeforeInputKeyboardPaste(
      editor,
      event,
      () => "user",
      () => null
    )

    expect(handled).toBe(true)
    expect(event.prevented).toBe(true)
    expect(serializeToMarkdown(editor.getJSON())).toBe("line 1\n\nline 2")
    editor.destroy()
  })

  it("should fall through when insertReplacementText targets a non-collapsed range", () => {
    const editor = createTestEditor("teh end")
    setCursor(editor, " end")

    const event = {
      ...makeBeforeInput("insertReplacementText", "the"),
      getTargetRanges: () => [{ collapsed: false }],
    }
    const handled = handleBeforeInputKeyboardPaste(
      editor,
      event,
      () => "user",
      () => null
    )

    expect({ handled, prevented: event.prevented, markdown: serializeToMarkdown(editor.getJSON()) }).toEqual({
      handled: false,
      prevented: false,
      markdown: "teh end",
    })
    editor.destroy()
  })

  it("falls back to a plain-text insert when markdown parsing throws (payload never lost)", () => {
    const editor = createTestEditor("")
    editor.commands.setTextSelection(editor.state.doc.content.size)

    const event = makeBeforeInput("insertText", "hello @user\nworld")
    const handled = handleBeforeInputKeyboardPaste(editor, event, () => {
      throw new Error("lookup exploded")
    })

    expect(handled).toBe(true)
    expect(event.prevented).toBe(true)
    expect(editor.state.doc.textContent).toContain("hello @user")
    expect(editor.state.doc.textContent).toContain("world")
    editor.destroy()
  })
})

describe("handleBeforeInputAtomDelete (Android atom deletion)", () => {
  function emojiDoc(prefix: string, suffix: string): JSONContent {
    const inline: JSONContent[] = []
    if (prefix) inline.push({ type: "text", text: prefix })
    inline.push({ type: "emoji", attrs: { shortcode: "rocket", emoji: "🚀" } })
    if (suffix) inline.push({ type: "text", text: suffix })
    return {
      type: "doc",
      content: [{ type: "paragraph", content: inline }],
    }
  }

  it("deletes the inline atom on deleteContentBackward when caret sits right after it", () => {
    const editor = createTestEditor(emojiDoc("hi ", " end"))
    editor.commands.setTextSelection(findTextPosition(editor, " end"))

    const event = makeBeforeInput("deleteContentBackward")
    const handled = handleBeforeInputAtomDelete(editor, event)

    expect(handled).toBe(true)
    expect(event.prevented).toBe(true)
    expect(serializeToMarkdown(editor.getJSON())).toBe("hi  end")
    editor.destroy()
  })

  it("deletes a non-empty selection containing an inline atom", () => {
    const editor = createTestEditor(emojiDoc("hi ", " end"))
    editor.commands.setTextSelection({
      from: findTextPosition(editor, "hi "),
      to: findTextPosition(editor, " end"),
    })

    const event = makeBeforeInput("deleteContentBackward")
    const handled = handleBeforeInputAtomDelete(editor, event)

    expect(handled).toBe(true)
    expect(event.prevented).toBe(true)
    expect(serializeToMarkdown(editor.getJSON())).toBe(" end")
    editor.destroy()
  })

  it("deletes a NodeSelection on an inline atom in one keystroke (Firefox Android)", () => {
    const editor = createTestEditor(emojiDoc("hi ", " end"))
    const atomPos = findTextPosition(editor, " end") - 1
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, atomPos)))

    const handled = deleteAdjacentInlineAtom(editor, "backward")

    expect(handled).toBe(true)
    expect(serializeToMarkdown(editor.getJSON())).toBe("hi  end")
    editor.destroy()
  })

  it("deletes the adjacent atom from beforeinput while composing", () => {
    const editor = createTestEditor(emojiDoc("hi ", " end"))
    editor.commands.setTextSelection(findTextPosition(editor, " end"))
    ;(editor.view as unknown as { input: { composing: boolean } }).input.composing = true

    const event = makeBeforeInput("deleteContentBackward")
    const handled = handleBeforeInputAtomDelete(editor, event)

    expect(handled).toBe(true)
    expect(event.prevented).toBe(true)
    expect(serializeToMarkdown(editor.getJSON())).toBe("hi  end")
    editor.destroy()
  })

  it("should leave plain character deletion to ProseMirror when the caret follows text", () => {
    const editor = createTestEditor("hello world")
    setCursor(editor, " world")

    const event = makeBeforeInput("deleteContentBackward")
    const keymapHandled = deleteAdjacentInlineAtom(editor, "backward")
    const beforeInputHandled = handleBeforeInputAtomDelete(editor, event)

    expect({
      keymapHandled,
      beforeInputHandled,
      prevented: event.prevented,
      markdown: serializeToMarkdown(editor.getJSON()),
    }).toEqual({ keymapHandled: false, beforeInputHandled: false, prevented: false, markdown: "hello world" })
    editor.destroy()
  })

  it("flushes a pending DOM selection before checking the delete target", () => {
    const editor = createTestEditor(emojiDoc("hi ", " end"))
    editor.commands.setTextSelection(findTextPosition(editor, "hi "))
    const domObserver = (editor.view as unknown as { domObserver: { flush: () => void } }).domObserver
    const originalFlush = domObserver.flush.bind(domObserver)
    let flushed = false

    domObserver.flush = () => {
      flushed = true
      editor.commands.setTextSelection(findTextPosition(editor, " end"))
    }

    const event = makeBeforeInput("deleteContentBackward")
    const handled = handleBeforeInputAtomDelete(editor, event)
    domObserver.flush = originalFlush

    expect(flushed).toBe(true)
    expect(handled).toBe(true)
    expect(event.prevented).toBe(true)
    expect(serializeToMarkdown(editor.getJSON())).toBe("hi  end")
    editor.destroy()
  })
})

describe("handleBeforeInputGraphemeDelete (mobile emoji text deletion)", () => {
  it("deletes a text emoji as one grapheme on deleteContentBackward", () => {
    const editor = createTestEditor("hi 🚀 end")
    editor.commands.setTextSelection(findTextPosition(editor, " end"))

    const event = makeBeforeInput("deleteContentBackward")
    const handled = handleBeforeInputGraphemeDelete(editor, event)

    expect(handled).toBe(true)
    expect(event.prevented).toBe(true)
    expect(serializeToMarkdown(editor.getJSON())).toBe("hi  end")
    editor.destroy()
  })

  it("deletes a zwj emoji sequence as one grapheme", () => {
    const editor = createTestEditor("hi 👨‍👩‍👧‍👦 end")
    editor.commands.setTextSelection(findTextPosition(editor, " end"))

    const event = makeBeforeInput("deleteContentBackward")
    const handled = handleBeforeInputGraphemeDelete(editor, event)

    expect(handled).toBe(true)
    expect(event.prevented).toBe(true)
    expect(serializeToMarkdown(editor.getJSON())).toBe("hi  end")
    editor.destroy()
  })
})

describe("markdown table input rule", () => {
  function pressEnter(editor: Editor) {
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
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

  it("converts header + separator paragraphs into a table when Enter is pressed", () => {
    const editor = createTestEditor({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "| name | age |" }] },
        { type: "paragraph", content: [{ type: "text", text: "| --- | --- |" }] },
      ],
    })
    editor.commands.focus("end")

    expect(pressEnter(editor)).toBe(true)

    const tableNode = (editor.getJSON().content ?? []).find((b) => b.type === "table")
    expect(tableNode).toBeDefined()
    expect(tableNode?.content).toHaveLength(1)
    editor.destroy()
  })

  it("does not convert a paragraph that just happens to contain a pipe", () => {
    const editor = createTestEditor({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "pipe | only" }] }],
    })
    editor.commands.focus("end")

    pressEnter(editor)

    const json = editor.getJSON()
    expect((json.content ?? []).some((b) => b.type === "table")).toBe(false)
    editor.destroy()
  })
})

describe("arrow and backspace keys at block edges", () => {
  function press(editor: Editor, key: string) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
    editor.view.someProp("handleKeyDown", (handle) => handle(editor.view, event))
  }

  it("should pull a paragraph into the quote above as its own line on Backspace", () => {
    const editor = createTestEditor("> quoted\n\nafter")
    editor.commands.setTextSelection(findTextPosition(editor, "after"))

    press(editor, "Backspace")

    expect(editor.getJSON().content).toMatchObject([
      {
        type: "blockquote",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "quoted" }] },
          { type: "paragraph", content: [{ type: "text", text: "after" }] },
        ],
      },
    ])
    editor.destroy()
  })

  it("should join a later quote line to the line above on Backspace", () => {
    const line = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] })
    const editor = createTestEditor({
      type: "doc",
      content: [{ type: "blockquote", content: [line("first"), line("second")] }],
    })
    editor.commands.setTextSelection(findTextPosition(editor, "second"))

    press(editor, "Backspace")

    expect(editor.getJSON().content).toMatchObject([{ type: "blockquote", content: [line("firstsecond")] }])
    editor.destroy()
  })

  it("should not insert a paragraph above a leading code block on ArrowUp", () => {
    const editor = createTestEditor("```\ncode\n```")
    editor.commands.setTextSelection(findTextPosition(editor, "code"))
    const before = editor.getJSON()

    press(editor, "ArrowUp")

    expect(editor.getJSON()).toEqual(before)
    editor.destroy()
  })
})
