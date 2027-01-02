import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render } from "@testing-library/react"
import { Editor } from "@tiptap/core"
import { NodeSelection } from "@tiptap/pm/state"
import type { JSONContent } from "@threahq/types"
import { serializeClipboardSlice } from "./clipboard-copy"
import { ComposerPillDndProvider } from "./composer-pill-dnd"
import { createEditorExtensions } from "./editor-extensions"
import { drawNodesWithoutReact } from "@/test/static-node-views"
import {
  ComposerPillDragPluginKey,
  composerPillDropPoint,
  createComposerPillMoveTransaction,
  dropPositionAt,
} from "./composer-pill-drag-extension"

const openEditors: Editor[] = []
let originalVibrateDescriptor: PropertyDescriptor | undefined
let vibrateMocked = false

function mountPillDnd(editor: Editor) {
  render(<ComposerPillDndProvider editor={editor} />)
}

afterEach(() => {
  cleanup()
  while (openEditors.length > 0) {
    const editor = openEditors.pop()!
    const element = editor.view.dom.parentElement
    editor.destroy()
    element?.remove()
  }
  if (vibrateMocked) {
    if (originalVibrateDescriptor) {
      Object.defineProperty(window.navigator, "vibrate", originalVibrateDescriptor)
    } else {
      delete (window.navigator as unknown as { vibrate?: Navigator["vibrate"] }).vibrate
    }
    originalVibrateDescriptor = undefined
    vibrateMocked = false
  }
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function pill(type: "mention" | "channelLink" | "slashCommand"): JSONContent {
  if (type === "mention") return { type, attrs: { id: "usr_1", slug: "alice", mentionType: "user" } }
  if (type === "channelLink") return { type, attrs: { id: "stream_1", slug: "design" } }
  return { type, attrs: { name: "invite", clientActionId: null } }
}

function createPillEditor(content: JSONContent[] = [pill("mention"), pill("channelLink"), pill("slashCommand")]) {
  const element = document.createElement("div")
  document.body.appendChild(element)
  const editor = new Editor({
    element,
    extensions: createEditorExtensions({ placeholder: "Type a message..." }),
    content: { type: "doc", content: [{ type: "paragraph", content }] },
  })
  drawNodesWithoutReact(editor)
  openEditors.push(editor)
  mountPillDnd(editor)
  return editor
}

function nodePos(editor: Editor, type: string): number {
  let result = -1
  editor.state.doc.descendants((node, pos) => {
    if (result === -1 && node.type.name === type) result = pos
  })
  if (result === -1) throw new Error(`${type} not found`)
  return result
}

function childTypes(editor: Editor): string[] {
  return editor.state.doc.firstChild?.content.content.map((node) => node.type.name) ?? []
}

function touch(identifier: number, clientX: number, clientY: number): Touch {
  return { identifier, clientX, clientY } as Touch
}

function tapPill(source: HTMLElement, identifier = 1, clientX = 10, clientY = 10) {
  fireEvent.touchStart(source, { touches: [touch(identifier, clientX, clientY)] })
  fireEvent.touchEnd(document, {
    touches: [],
    changedTouches: [touch(identifier, clientX, clientY)],
  })
}

describe("composer pill moves", () => {
  it("marks the pills and cards a range selection covers", () => {
    const editor = createPillEditor([
      pill("mention"),
      { type: "text", text: " and " },
      { type: "math", attrs: { tex: "x^2", display: false } },
    ])
    const marked = () => ({
      pills: editor.view.dom.querySelectorAll('.composer-pill-in-selection[data-type="mention"]').length,
      cards: editor.view.dom.querySelectorAll('.composer-card-in-selection[data-type="math"]').length,
    })

    editor.commands.setTextSelection(4)
    const caret = marked()
    editor.commands.selectAll()

    expect({ caret, all: marked() }).toEqual({ caret: { pills: 0, cards: 0 }, all: { pills: 1, cards: 1 } })
  })

  it("snaps a text drop to whitespace instead of splitting a word", () => {
    const editor = createPillEditor([pill("mention"), { type: "text", text: "hello world" }])
    const sourcePos = nodePos(editor, "mention")
    const source = editor.state.doc.nodeAt(sourcePos)!

    expect(composerPillDropPoint(editor.state.doc, 5, source)).toBe(7)
    const tr = createComposerPillMoveTransaction(editor.state, sourcePos, 5)

    expect(tr).not.toBeNull()
    editor.view.dispatch(tr!)
    expect(editor.getJSON().content?.[0]?.content).toEqual([
      { type: "text", text: "hello" },
      pill("mention"),
      { type: "text", text: " world" },
    ])
  })

  it("separates a pill dropped flush against another with a space, so a caret fits between", () => {
    const editor = createPillEditor()
    const sourcePos = nodePos(editor, "mention")
    const tr = createComposerPillMoveTransaction(editor.state, sourcePos, nodePos(editor, "slashCommand") + 1)
    editor.view.dispatch(tr!)

    expect(editor.getJSON().content?.[0]?.content).toEqual([
      pill("channelLink"),
      pill("slashCommand"),
      { type: "text", text: " " },
      pill("mention"),
    ])
    expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1)
  })

  it("deletes a padded pill's separator with it under Backspace", () => {
    const editor = createPillEditor([pill("mention"), { type: "text", text: " " }, pill("channelLink")])
    editor.commands.setNodeSelection(nodePos(editor, "channelLink"))

    fireEvent.keyDown(editor.view.dom, { key: "Backspace" })

    expect(editor.getJSON().content?.[0]?.content).toEqual([pill("mention")])
  })

  it("keeps a pill node-selected under typing: the text lands after it instead of replacing it", () => {
    const editor = createPillEditor()
    const mentionPos = nodePos(editor, "mention")
    editor.commands.setNodeSelection(mentionPos)

    const handled = editor.view.someProp("handleTextInput", (handler) =>
      handler(editor.view, mentionPos, mentionPos + 1, " ", () => editor.state.tr)
    )

    expect(handled).toBe(true)
    expect(editor.getJSON().content?.[0]?.content).toEqual([
      pill("mention"),
      { type: "text", text: " " },
      pill("channelLink"),
      pill("slashCommand"),
    ])
    expect(editor.state.selection.empty).toBe(true)
    expect(editor.state.selection.from).toBe(mentionPos + 2)
  })
})

describe("composer pill drag gestures", () => {
  it("drops the pill where the pointer was released, not where the last move landed", () => {
    const editor = createPillEditor()
    const source = editor.view.dom.querySelector<HTMLElement>('[data-type="mention"]')!
    const midPos = nodePos(editor, "slashCommand")
    const endPos = midPos + 1
    vi.spyOn(editor.view, "posAtCoords").mockImplementation(({ left }) => ({
      pos: left >= 30 ? endPos : midPos,
      inside: -1,
      affinity: 0,
    }))

    fireEvent.mouseDown(source, { button: 0, clientX: 10, clientY: 10 })
    fireEvent.mouseMove(document, { buttons: 1, clientX: 18, clientY: 10 })
    expect(ComposerPillDragPluginKey.getState(editor.state)?.dropPos).toBe(midPos)

    fireEvent.mouseUp(source, { button: 0, clientX: 40, clientY: 10 })
    expect(childTypes(editor)).toEqual(["channelLink", "slashCommand", "text", "mention"])
  })

  it("selects and serializes a pill on a touch tap", () => {
    const editor = createPillEditor()
    const source = editor.view.dom.querySelector<HTMLElement>('[data-type="mention"]')!

    tapPill(source, 7)

    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect(editor.state.selection.from).toBe(nodePos(editor, "mention"))
    expect(source).toHaveClass("ProseMirror-selectednode")
    expect(serializeClipboardSlice(editor.state.selection.content(), editor.view)).toBe("[@alice](user:usr_1)")
  })

  it("claims an unselected native long press, then selects the pill on stationary release", () => {
    vi.useFakeTimers()
    const editor = createPillEditor()
    const source = editor.view.dom.querySelector<HTMLElement>('[data-type="mention"]')!

    fireEvent.touchStart(source, { touches: [touch(7, 10, 10)] })
    const selectStart = new Event("selectstart", { bubbles: true, cancelable: true })
    source.dispatchEvent(selectStart)
    expect(selectStart.defaultPrevented).toBe(true)

    const contextMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    source.dispatchEvent(contextMenu)
    expect(contextMenu.defaultPrevented).toBe(true)
    expect(editor.view.dom.querySelector(".composer-pill-dragging")).not.toBeNull()
    expect(document.querySelector(".composer-pill-touch-guide")).not.toBeNull()

    fireEvent.touchEnd(document, { touches: [], changedTouches: [touch(7, 10, 10)] })
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect(editor.state.selection.from).toBe(nodePos(editor, "mention"))
    expect(editor.view.dom.querySelector(".composer-pill-dragging")).toBeNull()
    expect(document.querySelector(".composer-pill-touch-guide")).toBeNull()
  })

  it("drags an unselected pill after a hold starts moving", () => {
    vi.useFakeTimers()
    const editor = createPillEditor()
    const source = editor.view.dom.querySelector<HTMLElement>('[data-type="mention"]')!
    const dropPos = nodePos(editor, "slashCommand") + 1
    vi.spyOn(editor.view, "posAtCoords").mockReturnValue({ pos: dropPos, inside: -1, affinity: 0 })

    fireEvent.touchStart(source, { touches: [touch(7, 10, 10)] })
    vi.advanceTimersByTime(499)
    fireEvent.touchMove(document, { touches: [touch(7, 10, 10)] })
    expect(editor.view.dom.querySelector(".composer-pill-dragging")).toBeNull()

    vi.advanceTimersByTime(1)
    expect(editor.view.dom.querySelector(".composer-pill-dragging")).not.toBeNull()
    const contextMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    source.dispatchEvent(contextMenu)
    expect(contextMenu.defaultPrevented).toBe(true)

    fireEvent.touchMove(document, { touches: [touch(7, 21, 10)] })
    expect(editor.view.dom.querySelector(".composer-pill-dragging")).not.toBeNull()

    fireEvent.touchEnd(document, { touches: [], changedTouches: [touch(7, 21, 10)] })
    expect(childTypes(editor)).toEqual(["channelLink", "slashCommand", "text", "mention"])
  })

  it("cancels an active drag when a second finger lands outside the editor", () => {
    vi.useFakeTimers()
    const editor = createPillEditor()
    const source = editor.view.dom.querySelector<HTMLElement>('[data-type="mention"]')!

    tapPill(source)
    vi.advanceTimersByTime(401)
    fireEvent.touchStart(source, { touches: [touch(3, 10, 10)] })
    fireEvent.touchMove(document, { touches: [touch(3, 21, 10)] })
    expect(editor.view.dom.querySelector(".composer-pill-dragging")).not.toBeNull()

    fireEvent.touchStart(document.body, { touches: [touch(3, 21, 10), touch(4, 50, 50)] })
    vi.advanceTimersByTime(401)
    fireEvent.touchEnd(document, { touches: [touch(4, 50, 50)], changedTouches: [touch(3, 10, 10)] })

    const compatibilityMouseDown = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: 21,
      clientY: 10,
    })
    source.dispatchEvent(compatibilityMouseDown)

    expect(childTypes(editor)).toEqual(["mention", "channelLink", "slashCommand"])
    expect(compatibilityMouseDown.defaultPrevented).toBe(true)
    expect(editor.view.dom.querySelector(".composer-pill-dragging")).toBeNull()
    expect(document.querySelector(".composer-pill-touch-guide")).toBeNull()
  })
})

describe("composer pill drop points", () => {
  it("splits a hovered pill at its midpoint instead of asking for a text position", () => {
    const editor = createPillEditor()
    const source = editor.state.doc.nodeAt(nodePos(editor, "mention"))!
    const hovered = editor.view.dom.querySelector<HTMLElement>('[data-type="channelLink"]')!
    const hoveredPos = nodePos(editor, "channelLink")
    vi.spyOn(hovered, "getBoundingClientRect").mockReturnValue({ left: 100, width: 20 } as DOMRect)
    vi.spyOn(document, "elementFromPoint").mockReturnValue(hovered)
    const posAtCoords = vi.spyOn(editor.view, "posAtCoords")

    expect(dropPositionAt(editor.view, 104, 10, source)).toBe(hoveredPos)
    expect(dropPositionAt(editor.view, 116, 10, source)).toBe(hoveredPos + 1)
    expect(posAtCoords).not.toHaveBeenCalled()
  })
})

describe("composer pill drag sensor", () => {
  function isDragging(editor: Editor): boolean {
    return editor.view.dom.querySelector(".composer-pill-dragging") !== null
  }

  it("cancels an in-flight drag on Escape, on window blur, and on a second finger", () => {
    vi.useFakeTimers()
    const editor = createPillEditor()
    const source = () => editor.view.dom.querySelector<HTMLElement>('[data-type="mention"]')!

    fireEvent.mouseDown(source(), { button: 0, clientX: 10, clientY: 10 })
    fireEvent.mouseMove(document, { buttons: 1, clientX: 18, clientY: 10 })
    expect(isDragging(editor)).toBe(true)
    fireEvent.keyDown(document, { key: "Escape" })
    expect(isDragging(editor)).toBe(false)

    fireEvent.mouseDown(source(), { button: 0, clientX: 10, clientY: 10 })
    fireEvent.mouseMove(document, { buttons: 1, clientX: 18, clientY: 10 })
    expect(isDragging(editor)).toBe(true)
    fireEvent.blur(window)
    expect(isDragging(editor)).toBe(false)

    fireEvent.mouseUp(document, { button: 0, clientX: 18, clientY: 10 })
    fireEvent.touchStart(source(), { touches: [touch(9, 10, 10)] })
    vi.advanceTimersByTime(500)
    expect(isDragging(editor)).toBe(true)
    fireEvent.touchStart(document.body, { touches: [touch(9, 10, 10), touch(10, 50, 50)] })
    expect(isDragging(editor)).toBe(false)
    expect(childTypes(editor)).toEqual(["mention", "channelLink", "slashCommand"])
  })
})
