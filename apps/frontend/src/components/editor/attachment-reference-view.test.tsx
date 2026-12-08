import { describe, it, expect, afterEach, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useEffect } from "react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import type { Editor } from "@tiptap/core"
import { EditorContent, useEditor } from "@tiptap/react"
import { createEditorExtensions } from "./editor-extensions"
import type { AttachmentReferenceAttrs } from "./attachment-reference-extension"

const IMAGE: AttachmentReferenceAttrs = {
  id: "attach_01IMG",
  filename: "photo.png",
  mimeType: "image/png",
  sizeBytes: 2048,
  status: "uploaded",
  imageIndex: 1,
  error: null,
  display: "pill",
}

function Harness({ attrs, onReady }: { attrs: AttachmentReferenceAttrs; onReady: (editor: Editor) => void }) {
  const editor = useEditor({
    extensions: createEditorExtensions({ placeholder: "Type a message..." }),
    content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "attachmentReference", attrs }] }] },
  })
  useEffect(() => {
    if (editor) onReady(editor)
  }, [editor, onReady])
  return <EditorContent editor={editor} />
}

function mount(attrs: AttachmentReferenceAttrs): () => Editor {
  let editor: Editor | null = null
  render(
    <MemoryRouter initialEntries={["/w/ws_1"]}>
      <Routes>
        <Route path="/w/:workspaceId" element={<Harness attrs={attrs} onReady={(e) => (editor = e)} />} />
      </Routes>
    </MemoryRouter>
  )
  return () => editor!
}

function nodeAttrs(editor: Editor) {
  return editor.state.doc.firstChild?.firstChild?.attrs
}

async function findInNode<T extends Element = HTMLElement>(selector = "") {
  const query = `[data-type="attachment-reference"] ${selector}`.trim()
  return waitFor(() => {
    const el = document.querySelector<T>(query)
    if (!el) throw new Error(`${query} not rendered`)
    return el
  })
}

function pill(name: string) {
  return findInNode(`button[aria-label="${name}"]`)
}

describe("AttachmentReferenceView", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("should set display to inline when Show as image is chosen from an image pill", async () => {
    const getEditor = mount(IMAGE)
    fireEvent.click(await pill("photo.png"))
    fireEvent.click(await screen.findByRole("button", { name: "Show as image" }))
    expect(nodeAttrs(getEditor())).toEqual({ ...IMAGE, display: "inline" })
    await waitFor(() => expect(screen.queryByRole("button", { name: "Show as image" })).toBeNull())
  })

  it("should return focus to the composer after the pill when the action is chosen", async () => {
    const getEditor = mount(IMAGE)
    fireEvent.click(await pill("photo.png"))
    fireEvent.click(await screen.findByRole("button", { name: "Show as image" }))
    await waitFor(() => expect(getEditor().isFocused).toBe(true))
    expect({
      caret: getEditor().state.selection.from,
      tooltip: document.querySelector('[role="tooltip"]'),
    }).toEqual({ caret: 2, tooltip: null })
  })

  it("should keep display inline when the upload settles after the switch", async () => {
    const getEditor = mount({ ...IMAGE, id: "temp_1", status: "uploading" })
    fireEvent.click(await pill("photo.png"))
    fireEvent.click(await screen.findByRole("button", { name: "Show as image" }))
    act(() => {
      getEditor().commands.updateAttachmentReference("temp_1", { id: IMAGE.id, status: "uploaded" })
    })
    await findInNode("img")
    expect(nodeAttrs(getEditor())).toEqual({ ...IMAGE, display: "inline" })
  })

  it("should keep the skeleton and re-request a failed image with backoff", async () => {
    mount({ ...IMAGE, display: "inline" })
    const failed = await findInNode("img")
    vi.useFakeTimers()
    try {
      fireEvent.error(failed)
      expect({
        unavailable: screen.queryByText("Image unavailable") !== null,
        skeleton: document.querySelector('[data-type="attachment-reference"] .animate-pulse') !== null,
      }).toEqual({ unavailable: false, skeleton: true })

      await act(() => vi.advanceTimersByTimeAsync(2_000))
      const retried = document.querySelector('[data-type="attachment-reference"] img')
      fireEvent.load(retried!)
      expect({ remounted: retried !== failed, unavailable: screen.queryByText("Image unavailable") !== null }).toEqual({
        remounted: true,
        unavailable: false,
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it("should replace the skeleton with an unavailable notice once the image's load retries run out", async () => {
    mount({ ...IMAGE, display: "inline" })
    await findInNode("img")
    vi.useFakeTimers()
    try {
      for (let attempt = 0; attempt < 10; attempt++) {
        fireEvent.error(document.querySelector('[data-type="attachment-reference"] img')!)
        await act(() => vi.advanceTimersByTimeAsync(30_000))
      }
    } finally {
      vi.useRealTimers()
    }
    expect(screen.queryByText("Image unavailable")).not.toBeNull()
    expect({
      img: document.querySelector('[data-type="attachment-reference"] img'),
      skeleton: document.querySelector('[data-type="attachment-reference"] .animate-pulse'),
    }).toEqual({ img: null, skeleton: null })
  })

  it("should set display back to pill when Show as chip is chosen from an inline image", async () => {
    const getEditor = mount({ ...IMAGE, display: "inline" })
    fireEvent.click(await pill("photo.png"))
    fireEvent.click(await screen.findByRole("button", { name: "Show as chip" }))
    expect(nodeAttrs(getEditor())).toEqual({ ...IMAGE, display: "pill" })
  })
})
