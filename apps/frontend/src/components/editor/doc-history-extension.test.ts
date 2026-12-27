import { DOC_FRAGMENT, type JSONContent } from "@threahq/types"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Editor } from "@tiptap/core"
import * as Y from "yjs"
import { prosemirrorJSONToYDoc } from "y-prosemirror"
import { getThreaSchema } from "@threahq/prosemirror/schema"
import { UNDO_PAUSE_MS, stepDocHistory } from "./doc-history-extension"
import { createDocumentExtensions } from "./editor-extensions"
import { insertPastedText } from "./multiline-blocks"

const KEYSTROKE_MS = 80

const editors: Editor[] = []

function createEditor(ydoc = new Y.Doc()): Editor {
  const element = document.createElement("div")
  document.body.append(element)
  const editor = new Editor({ element, extensions: createDocumentExtensions({ ydoc, awareness: null }) })
  editor.on("destroy", () => element.remove())
  editors.push(editor)
  return editor
}

function type(editor: Editor, text: string, gap = KEYSTROKE_MS) {
  for (const char of text) {
    vi.advanceTimersByTime(gap)
    const { from, to } = editor.state.selection
    const insert = () => editor.state.tr.insertText(char, from, to)
    const handled = editor.view.someProp("handleTextInput", (handle) => handle(editor.view, from, to, char, insert))
    if (!handled) editor.view.dispatch(insert())
  }
}

function press(editor: Editor, key: string, modifiers: KeyboardEventInit = {}) {
  vi.advanceTimersByTime(KEYSTROKE_MS)
  editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }))
}

function erase(editor: Editor, count: number) {
  for (let i = 0; i < count; i++) {
    vi.advanceTimersByTime(KEYSTROKE_MS)
    const { head } = editor.state.selection
    editor.view.dispatch(editor.state.tr.delete(head - 1, head))
  }
}

function tick(editor: Editor, index = 0) {
  const checkbox = editor.view.dom.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[index]
  checkbox.checked = !checkbox.checked
  checkbox.dispatchEvent(new Event("change", { bubbles: true }))
}

function snapshot(editor: Editor): string {
  const lines: string[] = []
  editor.state.doc.descendants((node, _pos, parent) => {
    if (!node.isTextblock) return
    let mark = ""
    if (parent?.type.name === "taskItem") mark = parent.attrs.checked ? "[x] " : "[ ] "
    lines.push(mark + node.textContent)
  })
  return lines.join("\n")
}

function undoAll(editor: Editor): string[] {
  const seen: string[] = []
  while (stepDocHistory(editor, "undo")) seen.push(snapshot(editor))
  return seen
}

function connect(a: Y.Doc, b: Y.Doc) {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a), "remote")
  a.on("update", (update, origin) => origin !== "remote" && Y.applyUpdate(b, update, "remote"))
  b.on("update", (update, origin) => origin !== "remote" && Y.applyUpdate(a, update, "remote"))
}

const taskList = (...texts: string[]): JSONContent => ({
  type: "doc",
  content: [
    {
      type: "taskList",
      content: texts.map((text) => ({
        type: "taskItem",
        attrs: { checked: false },
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      })),
    },
  ],
})

const docOf = (json: JSONContent) => prosemirrorJSONToYDoc(getThreaSchema(), json, DOC_FRAGMENT)

describe("DocHistory", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    for (const editor of editors.splice(0)) editor.destroy()
    vi.useRealTimers()
  })

  describe("what one undo takes back", () => {
    it("should take back a phrase typed without stopping", () => {
      const editor = createEditor()
      type(editor, "Saker och ting")
      expect(undoAll(editor)).toEqual([""])
    })

    it("should start a new step at the word after a pause", () => {
      const editor = createEditor()
      type(editor, "Saker ")
      vi.advanceTimersByTime(UNDO_PAUSE_MS)
      type(editor, "och ting")
      expect(undoAll(editor)).toEqual(["Saker ", ""])
    })

    it("should start a new step when the pause came before the space", () => {
      const editor = createEditor()
      type(editor, "Saker")
      vi.advanceTimersByTime(UNDO_PAUSE_MS)
      type(editor, " och")
      vi.advanceTimersByTime(UNDO_PAUSE_MS)
      editor.view.dispatch(editor.state.tr.insertText(" ting"))
      expect(undoAll(editor)).toEqual(["Saker och", "Saker", ""])
    })

    it("should never split a word, however slowly it is typed", () => {
      const editor = createEditor()
      type(editor, "milk eggs", UNDO_PAUSE_MS * 2)
      expect(undoAll(editor)).toEqual(["milk", ""])
    })

    it("should start a new step at each sentence", () => {
      const editor = createEditor()
      type(editor, "Buy milk. Version 3.14 is out! Done")
      expect(undoAll(editor)).toEqual(["Buy milk. Version 3.14 is out! ", "Buy milk. ", ""])
    })

    it("should take back a new line together with what was typed on it", () => {
      const editor = createEditor()
      type(editor, "milk")
      press(editor, "Enter")
      vi.advanceTimersByTime(UNDO_PAUSE_MS)
      type(editor, "eggs")
      expect(undoAll(editor)).toEqual(["milk", ""])
    })

    it("should start a new step when the caret moved in between", () => {
      const editor = createEditor()
      type(editor, "milk eggs")
      editor.commands.setTextSelection(5)
      type(editor, "y")
      expect(undoAll(editor)).toEqual(["milk eggs", ""])
    })

    it("should bring back typed words that were erased straight after", () => {
      const editor = createEditor()
      type(editor, "milk eggs")
      erase(editor, 9)
      expect(undoAll(editor)).toEqual(["milk eggs", ""])
    })

    it("should keep fixing a typo as one step", () => {
      const editor = createEditor()
      type(editor, "milk egsg")
      erase(editor, 2)
      type(editor, "gs")
      expect(undoAll(editor)).toEqual(["milk egsg", ""])
    })

    it("should keep a word an on-screen keyboard corrects in the step that typed it", () => {
      const editor = createEditor()
      type(editor, "to recieve")
      editor.view.dispatch(editor.state.tr.insertText("ei", 7, 9))
      type(editor, " it")
      expect({ typed: snapshot(editor), undone: undoAll(editor) }).toEqual({ typed: "to receive it", undone: [""] })
    })

    it("should treat replacing a selection as its own step", () => {
      const editor = createEditor()
      type(editor, "milk eggs")
      editor.commands.setTextSelection({ from: 6, to: 10 })
      type(editor, "bread")
      expect(undoAll(editor)).toEqual(["milk eggs", ""])
    })

    it("should treat a tick, a format and a paste as one step each, however fast they follow", () => {
      const editor = createEditor(docOf(taskList("milk")))
      editor.commands.setTextSelection(7)
      type(editor, " x")
      tick(editor)
      tick(editor)
      tick(editor)
      editor.commands.setTextSelection({ from: 3, to: 7 })
      editor.commands.toggleBold()
      expect(undoAll(editor)).toEqual(["[x] milk x", "[ ] milk x", "[x] milk x", "[ ] milk x", "[ ] milk"])
    })

    it("should keep a pasted word apart from the words around it", async () => {
      const editor = createEditor()
      type(editor, "milk ")
      editor.view.dom.dispatchEvent(new Event("paste", { bubbles: true, cancelable: true }))
      insertPastedText(
        editor,
        "eggs",
        () => "user",
        () => null,
        {}
      )
      await Promise.resolve()
      type(editor, " ok")
      expect(undoAll(editor)).toEqual(["milk eggs", "milk ", ""])
    })

    it("should keep a phrase whole when the editor re-renders or an empty paste lands in it", async () => {
      const editor = createEditor()
      type(editor, "m")
      editor.setOptions({})
      type(editor, "i")
      editor.view.dom.dispatchEvent(new Event("paste", { bubbles: true, cancelable: true }))
      await Promise.resolve()
      type(editor, "lk")
      expect(undoAll(editor)).toEqual([""])
    })

    it("should take back a formula as one step", () => {
      const editor = createEditor()
      type(editor, "Area ")
      editor.commands.insertMath()
      const at = editor.state.selection.from
      for (const tex of ["x", "x^", "x^2"]) editor.commands.setMathDraft(at, { tex, display: false })
      expect(undoAll(editor)).toEqual(["Area ", ""])
    })
  })

  it("should redo what it undid until something new is written", () => {
    const editor = createEditor(docOf(taskList("milk", "eggs")))
    tick(editor, 1)
    stepDocHistory(editor, "undo")
    const undone = snapshot(editor)
    stepDocHistory(editor, "redo")
    const redone = snapshot(editor)
    stepDocHistory(editor, "undo")
    tick(editor, 0)
    expect({ undone, redone, redoAfterNewEdit: stepDocHistory(editor, "redo"), now: snapshot(editor) }).toEqual({
      undone: "[ ] milk\n[ ] eggs",
      redone: "[ ] milk\n[x] eggs",
      redoAfterNewEdit: false,
      now: "[x] milk\n[ ] eggs",
    })
  })

  it("should redo a doc undone all the way to empty, even after the caret was placed in it", () => {
    const editor = createEditor()
    type(editor, "milk")
    press(editor, "Enter")
    type(editor, "eggs")
    const undone = undoAll(editor)
    editor.commands.setTextSelection(1)
    const redone: string[] = []
    while (stepDocHistory(editor, "redo")) redone.push(snapshot(editor))
    expect({ undone, redone }).toEqual({ undone: ["milk", ""], redone: ["milk", "milk\neggs"] })
  })

  it.each([
    ["checklist", (editor: Editor) => editor.commands.toggleTaskList()],
    ["quote", (editor: Editor) => editor.commands.toggleBlockquote()],
    ["table", (editor: Editor) => editor.commands.insertTable({ rows: 2, cols: 2 })],
  ])("should redo a %s that was the first thing in a new doc", (_name, start) => {
    const editor = createEditor()
    start(editor)
    type(editor, "milk")
    const written = editor.getJSON()
    const undone = undoAll(editor).at(-1)
    editor.commands.setTextSelection(1)
    while (stepDocHistory(editor, "redo"));
    expect({ undone, redone: editor.getJSON() }).toEqual({ undone: "", redone: written })
  })

  it("should undo an attachment while it is selected", () => {
    const editor = createEditor(docOf({ type: "doc", content: [{ type: "paragraph" }] }))
    editor.commands.insertAttachmentReferences([
      {
        id: "attach_1",
        filename: "notes.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
        status: "uploaded",
        imageIndex: null,
        error: null,
      },
    ])
    editor.commands.setNodeSelection(1)
    const undone = undoAll(editor).length
    expect({ undone, json: JSON.stringify(editor.getJSON()).includes("attach_1") }).toEqual({ undone: 1, json: false })
  })

  it("should put the caret back where the change was, not leave it where it had wandered", () => {
    const editor = createEditor()
    type(editor, "first")
    press(editor, "Enter")
    type(editor, "second")
    editor.commands.setTextSelection(3)
    type(editor, "XY")
    editor.commands.setTextSelection(12)
    stepDocHistory(editor, "undo")
    const undone = { text: snapshot(editor), caret: editor.state.selection.head }
    editor.commands.setTextSelection(12)
    stepDocHistory(editor, "redo")
    expect({ undone, redone: { text: snapshot(editor), caret: editor.state.selection.head } }).toEqual({
      undone: { text: "first\nsecond", caret: 3 },
      redone: { text: "fiXYrst\nsecond", caret: 5 },
    })
  })

  it("should leave the caret alone when a tick is undone", () => {
    const editor = createEditor(docOf(taskList("milk", "eggs")))
    editor.commands.setTextSelection(5)
    tick(editor, 1)
    stepDocHistory(editor, "undo")
    expect({ text: snapshot(editor), caret: editor.state.selection.head }).toEqual({
      text: "[ ] milk\n[ ] eggs",
      caret: 5,
    })
  })

  it("should keep one phrase one step while a collaborator types elsewhere, and leave their words in place", () => {
    const ydoc = docOf(taskList("mine", "theirs"))
    const peerDoc = new Y.Doc()
    const editor = createEditor(ydoc)
    const peer = createEditor(peerDoc)
    connect(ydoc, peerDoc)
    editor.commands.setTextSelection(7)
    peer.commands.setTextSelection(peer.state.doc.content.size - 3)
    type(editor, " and")
    type(peer, " too")
    type(editor, " more")
    const typed = snapshot(editor)
    expect({ typed, undone: undoAll(editor), peer: snapshot(peer) }).toEqual({
      typed: "[ ] mine and more\n[ ] theirs too",
      undone: ["[ ] mine\n[ ] theirs too"],
      peer: "[ ] mine\n[ ] theirs too",
    })
  })

  it("should not take back a teammate's tick made over yours", () => {
    const ydoc = docOf(taskList("milk"))
    const peerDoc = new Y.Doc()
    const editor = createEditor(ydoc)
    const peer = createEditor(peerDoc)
    connect(ydoc, peerDoc)
    tick(editor)
    tick(peer)
    tick(peer)
    expect({ undone: stepDocHistory(editor, "undo"), text: snapshot(editor) }).toEqual({
      undone: false,
      text: "[x] milk",
    })
  })

  it("should not undo once the doc turned read-only", () => {
    const editor = createEditor()
    type(editor, "milk")
    editor.setEditable(false)
    expect({ undone: stepDocHistory(editor, "undo"), text: snapshot(editor) }).toEqual({ undone: false, text: "milk" })
  })
})
