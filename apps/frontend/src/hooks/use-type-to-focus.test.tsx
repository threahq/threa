import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { render } from "@testing-library/react"
import { useTypeToFocus } from "./use-type-to-focus"

function Harness() {
  useTypeToFocus()
  return null
}

/** Zones + editors are page furniture here; the hook only reads the DOM. */
function buildDom(html: string) {
  document.body.innerHTML = html
}

function press(key: string, init: KeyboardEventInit = {}) {
  document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }))
}

/**
 * jsdom reports no client rects and an all-zero bounding box for everything;
 * opt elements in explicitly, with a box inside the viewport.
 */
function setVisible(el: Element, visible: boolean) {
  Object.defineProperty(el, "getClientRects", {
    configurable: true,
    value: () => (visible ? [{ width: 10, height: 10 }] : []),
  })
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => (visible ? { top: 100, bottom: 140, left: 0, right: 300 } : { top: 0, bottom: 0, left: 0, right: 0 }),
  })
}

let unmount: () => void

beforeEach(() => {
  document.body.innerHTML = ""
  unmount = render(<Harness />).unmount
})

afterEach(() => {
  unmount()
  document.body.innerHTML = ""
})

function editors() {
  return Array.from(document.querySelectorAll<HTMLElement>('[contenteditable="true"]'))
}

describe("useTypeToFocus", () => {
  it("a printable key focuses the zone's editor", () => {
    buildDom('<main data-editor-zone="main"><div contenteditable="true"></div></main>')
    const [editor] = editors()
    setVisible(editor, true)

    press("a")

    expect(document.activeElement).toBe(editor)
  })

  it("ignores modifier chords and non-printable keys", () => {
    buildDom('<main data-editor-zone="main"><div contenteditable="true"></div></main>')
    const [editor] = editors()
    setVisible(editor, true)

    press("a", { metaKey: true })
    press("k", { ctrlKey: true })
    press("Escape")
    press("ArrowDown")

    expect(document.activeElement).not.toBe(editor)
  })

  it("bails while an input already has focus", () => {
    buildDom('<input id="q" /><main data-editor-zone="main"><div contenteditable="true"></div></main>')
    const [editor] = editors()
    setVisible(editor, true)
    const input = document.getElementById("q") as HTMLInputElement
    input.focus()

    press("a")

    expect(document.activeElement).toBe(input)
  })

  it("bails mid-IME-composition", () => {
    buildDom('<main data-editor-zone="main"><div contenteditable="true"></div></main>')
    const [editor] = editors()
    setVisible(editor, true)

    press("a", { isComposing: true } as KeyboardEventInit)

    expect(document.activeElement).not.toBe(editor)
  })

  it("an open dialog with an editor takes the key; a dialog without one swallows it", () => {
    buildDom(
      '<div role="dialog" data-state="open"><div contenteditable="true" id="d"></div></div>' +
        '<main data-editor-zone="main"><div contenteditable="true" id="m"></div></main>'
    )
    const dialogEditor = document.getElementById("d") as HTMLElement
    setVisible(dialogEditor, true)
    setVisible(document.getElementById("m") as HTMLElement, true)

    press("a")
    expect(document.activeElement).toBe(dialogEditor)

    document.body.innerHTML = '<div role="dialog" data-state="open"><button id="b">Delete</button></div>'
    press("a")
    expect(document.activeElement).toBe(document.body)
  })

  it("the last-clicked zone wins, falling back to main when it has no editor", () => {
    buildDom(
      '<main data-editor-zone="main"><div contenteditable="true" id="m"></div></main>' +
        '<aside data-editor-zone="panel"><div contenteditable="true" id="p"></div></aside>'
    )
    const main = document.getElementById("m") as HTMLElement
    const panel = document.getElementById("p") as HTMLElement
    setVisible(main, true)
    setVisible(panel, true)

    document.querySelector("aside")!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    press("a")
    expect(document.activeElement).toBe(panel)

    // The whole panel goes away (the conversation closed), not just its editor —
    // a rendered panel without an editor deliberately keeps the keystroke.
    document.querySelector("aside")!.remove()
    main.blur()
    press("a")
    expect(document.activeElement).toBe(main)
  })
})

describe("useTypeToFocus card scopes", () => {
  /** Runs the hook's bounded rAF poll to completion. */
  function runFrames(count = 25) {
    for (let i = 0; i < count; i += 1) vi.advanceTimersByTime(16)
  }

  function clickIn(id: string) {
    document.getElementById(id)!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  }

  let execCommand: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    execCommand = vi.fn(() => true)
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("routes the key to the last-clicked card's editor, not the last card in the feed", () => {
    buildDom(
      '<main data-editor-zone="main">' +
        '<div data-type-capture-scope id="cardA"><div id="rowA"></div><div contenteditable="true" id="a"></div></div>' +
        '<div data-type-capture-scope id="cardB"><div contenteditable="true" id="b"></div></div>' +
        "</main>"
    )
    const a = document.getElementById("a") as HTMLElement
    const b = document.getElementById("b") as HTMLElement
    setVisible(a, true)
    setVisible(b, true)

    clickIn("rowA")
    press("x")

    expect(document.activeElement).toBe(a)
    expect(document.activeElement).not.toBe(b)
  })

  it("should swallow the key when the last-clicked card or a rendered panel has no editor", () => {
    buildDom(
      '<main data-editor-zone="main">' +
        '<div data-type-capture-scope id="cardA"><div id="rowA"></div></div>' +
        '<div data-type-capture-scope id="cardB"><div contenteditable="true" id="b"></div></div>' +
        "</main>" +
        '<aside data-editor-zone="panel"><div id="archivedNotice"></div></aside>'
    )
    setVisible(document.getElementById("b") as HTMLElement, true)

    clickIn("rowA")
    press("x")
    const afterCardClick = document.activeElement?.id ?? null

    clickIn("archivedNotice")
    press("y")
    const afterPanelClick = document.activeElement?.id ?? null

    expect({ afterCardClick, afterPanelClick }).toEqual({ afterCardClick: "", afterPanelClick: "" })
  })

  it("opens the clicked card's resting composer and types the swallowed character into it", () => {
    buildDom(
      '<main data-editor-zone="main">' +
        '<div data-type-capture-scope id="cardA"><div id="rowA"></div><button data-composer-opener id="opener"></button></div>' +
        '<div data-type-capture-scope id="cardB"><div contenteditable="true" id="b"></div></div>' +
        "</main>"
    )
    setVisible(document.getElementById("b") as HTMLElement, true)
    const cardA = document.getElementById("cardA") as HTMLElement
    const opener = document.getElementById("opener") as HTMLButtonElement
    setVisible(opener, true)
    // The real composer mounts on the opener's click, a frame or more later.
    opener.addEventListener("click", () => {
      opener.remove()
      const editor = document.createElement("div")
      editor.setAttribute("contenteditable", "true")
      editor.id = "a"
      cardA.appendChild(editor)
      setVisible(editor, true)
    })

    clickIn("rowA")
    const event = new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true })
    document.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    runFrames()

    expect(document.activeElement).toBe(document.getElementById("a"))
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "x")
    expect(document.activeElement).not.toBe(document.getElementById("b"))
  })

  it("accumulates keys pressed while the composer is still mounting and inserts them together", () => {
    buildDom(
      '<main data-editor-zone="main">' +
        '<div data-type-capture-scope id="cardA"><div id="rowA"></div><button data-composer-opener id="opener"></button></div>' +
        "</main>"
    )
    const cardA = document.getElementById("cardA") as HTMLElement
    const opener = document.getElementById("opener") as HTMLButtonElement
    setVisible(opener, true)
    // Mounts only after a couple of frames, leaving a real typing window.
    let framesUntilMount = 3
    opener.addEventListener("click", () => {
      const mount = () => {
        framesUntilMount -= 1
        if (framesUntilMount > 0) {
          requestAnimationFrame(mount)
          return
        }
        opener.remove()
        const editor = document.createElement("div")
        editor.setAttribute("contenteditable", "true")
        editor.id = "a"
        cardA.appendChild(editor)
        setVisible(editor, true)
      }
      requestAnimationFrame(mount)
    })

    clickIn("rowA")
    press("x")
    const second = new KeyboardEvent("keydown", { key: "y", bubbles: true, cancelable: true })
    document.dispatchEvent(second)
    expect(second.defaultPrevented).toBe(true)
    runFrames()

    expect(document.activeElement).toBe(document.getElementById("a"))
    expect(execCommand).toHaveBeenCalledTimes(1)
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "xy")
  })
})

describe("useTypeToFocus while a pane glides in", () => {
  function runFrames(count: number) {
    for (let i = 0; i < count; i += 1) vi.advanceTimersByTime(16)
  }

  let execCommand: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    execCommand = vi.fn(() => true)
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand })
    buildDom(
      '<main data-editor-zone="main"><div contenteditable="true" id="m"></div></main>' +
        '<div data-panel-tab="stream_t" data-pane-gliding=""><div data-editor-zone="panel" id="zone"></div></div>'
    )
    setVisible(document.getElementById("m")!, true)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function mountPanelEditor() {
    const editor = document.createElement("div")
    editor.setAttribute("contenteditable", "true")
    editor.id = "t"
    document.getElementById("zone")!.appendChild(editor)
    setVisible(editor, true)
    return editor
  }

  it("holds the keys until the pane lands and types them into the composer that takes focus", () => {
    const event = new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true })
    document.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    press("y")
    runFrames(5)
    expect(document.activeElement).toBe(document.body)

    document.querySelector("[data-pane-gliding]")!.removeAttribute("data-pane-gliding")
    runFrames(2)
    const editor = mountPanelEditor()
    editor.focus()
    runFrames(2)

    expect(execCommand).toHaveBeenCalledWith("insertText", false, "xy")
    expect(document.activeElement).toBe(editor)
  })
})
