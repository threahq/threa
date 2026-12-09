import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import type { JSONContent } from "@threahq/types"
import { applyExternalEditorContent, type ExternalContentEditor } from "./apply-external-content"

const DOC: JSONContent = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] }

function makeEditor(opts: { isFocused?: boolean; setContentImpl?: (editor: ExternalContentEditor) => void } = {}): {
  editor: ExternalContentEditor
  setContent: ReturnType<typeof vi.fn>
  focus: ReturnType<typeof vi.fn>
} {
  const focus = vi.fn()
  const editor: ExternalContentEditor = {
    isFocused: opts.isFocused ?? false,
    commands: {
      setContent: vi.fn(() => opts.setContentImpl?.(editor)),
      focus,
    },
  }
  return { editor, setContent: editor.commands.setContent as ReturnType<typeof vi.fn>, focus }
}

describe("applyExternalEditorContent", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("applies the content and clears the internal-update guard", () => {
    const { editor, setContent } = makeEditor()
    const isInternalUpdate = { current: false }

    const applied = applyExternalEditorContent(editor, DOC, isInternalUpdate)

    expect(applied).toBe(true)
    expect(setContent).toHaveBeenCalledWith(DOC)
    expect(isInternalUpdate.current).toBe(false)
  })

  it("never strands the internal-update guard when setContent throws", () => {
    const { editor } = makeEditor({
      setContentImpl: () => {
        throw new Error("unparseable doc")
      },
    })
    const isInternalUpdate = { current: false }

    const applied = applyExternalEditorContent(editor, DOC, isInternalUpdate)

    expect(applied).toBe(false)
    expect(isInternalUpdate.current).toBe(false)
  })

  it("restores focus after a successful replace if focus was dropped", () => {
    const { editor, focus } = makeEditor({
      isFocused: true,
      setContentImpl: (e) => {
        e.isFocused = false
      },
    })
    const isInternalUpdate = { current: false }

    applyExternalEditorContent(editor, DOC, isInternalUpdate)

    expect(focus).toHaveBeenCalledTimes(1)
    expect(focus).toHaveBeenCalledWith("end")
  })

  it("moves the caret to the end when the doc is replaced while focused", () => {
    const { editor, focus } = makeEditor({ isFocused: true })
    const isInternalUpdate = { current: false }

    applyExternalEditorContent(editor, DOC, isInternalUpdate)

    expect(focus).toHaveBeenCalledWith("end")
  })
})
