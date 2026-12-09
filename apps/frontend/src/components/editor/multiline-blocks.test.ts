import { describe, expect, it } from "vitest"
import { Editor } from "@tiptap/core"
import type { JSONContent } from "@tiptap/react"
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

function createTestEditor(content: string | JSONContent) {
  // Enable mention + emoji extensions so tests can build docs with those atoms.
  // The suggestion stubs are inert; we only need the schemas registered.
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

  // EditorBehaviors owns the Enter keymap that `handleBeforeInputNewline`
  // re-dispatches into, mirroring how rich-editor registers it.
  return new Editor({
    element: document.createElement("div"),
    extensions: [...extensions, EditorBehaviors],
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

    // Place the cursor in the middle of the bold word ("bol|d")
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
  it("exits a code block after a third newline via beforeinput", () => {
    const editor = createTestEditor("```\nconst x = 1\n```")

    editor.commands.setTextSelection(editor.state.doc.content.size - 1)

    const firstEvent = makeBeforeInput("insertParagraph")
    expect(handleBeforeInputNewline(editor, firstEvent)).toBe(true)
    expect(firstEvent.prevented).toBe(true)
    expect(editor.state.doc.firstChild?.type.name).toBe("codeBlock")
    expect(editor.state.doc.firstChild?.textContent).toBe("const x = 1\n")

    const secondEvent = makeBeforeInput("insertParagraph")
    expect(handleBeforeInputNewline(editor, secondEvent)).toBe(true)
    expect(secondEvent.prevented).toBe(true)
    expect(editor.state.doc.firstChild?.type.name).toBe("codeBlock")
    expect(editor.state.doc.firstChild?.textContent).toBe("const x = 1\n\n")
    expect(editor.isActive("codeBlock")).toBe(true)

    const thirdEvent = makeBeforeInput("insertParagraph")
    expect(handleBeforeInputNewline(editor, thirdEvent)).toBe(true)
    expect(thirdEvent.prevented).toBe(true)
    expect(editor.state.doc).toMatchObject({
      firstChild: { type: { name: "codeBlock" }, textContent: "const x = 1" },
      lastChild: { type: { name: "paragraph" } },
    })
    expect(editor.isActive("codeBlock")).toBe(false)
    editor.destroy()
  })

  it("reads Gboard's same-batch autocorrect before splitting, even under ProseMirror's deferred flush", () => {
    const editor = createTestEditor("- Fish and chops")
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    const view = editor.view as unknown as typeof editor.view & { domObserver: { flushSoon: () => void } }

    // Enter-and-pick as traced on Chrome Android: the IME deletes the word and
    // inserts the correction straight into the DOM, its `deleteContentBackward`
    // makes ProseMirror schedule a deferred flush (plain `flush()` is then a
    // no-op), and `insertParagraph` arrives before anything was read back.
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
    // The raw payload survives as text — never an empty composer.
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
    // Caret at the start of " end" — i.e. immediately after the emoji atom.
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
    // Simulate Firefox Android promoting the selection to a NodeSelection on
    // first Backspace. Position is the open-pos of the emoji atom.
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
    // Build the doc as raw paragraphs so the input rule (not the markdown
    // parser at editor-construction time) is what produces the table.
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
    // Without outer pipes and with only a single internal `|`, we can't
    // confidently say this is a table header — leave the paragraph alone.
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
