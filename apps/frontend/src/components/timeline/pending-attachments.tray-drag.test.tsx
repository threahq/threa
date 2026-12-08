import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { Editor } from "@tiptap/core"
import type { JSONContent } from "@threahq/types"
import { ComposerPillDndHost, ComposerPillDndProvider } from "@/components/editor/composer-pill-dnd"
import { countAttachmentReferences } from "@/components/editor/attachment-reference-counts"
import { createEditorExtensions } from "@/components/editor/editor-extensions"
import type { PendingAttachment } from "@/hooks/use-attachments"
import { extractUploadedAttachments, materializePendingAttachmentReferences } from "./message-input"
import { PendingAttachments } from "./pending-attachments"

const openEditors: Editor[] = []

afterEach(() => {
  cleanup()
  while (openEditors.length > 0) {
    const editor = openEditors.pop()!
    const element = editor.view.dom.parentElement
    editor.destroy()
    element?.remove()
  }
  vi.restoreAllMocks()
})

function attachment(overrides: Partial<PendingAttachment> = {}): PendingAttachment {
  return {
    id: "att_1",
    filename: "screenshot.png",
    mimeType: "image/png",
    sizeBytes: 2048,
    status: "uploaded",
    previewUrl: "blob:preview-1",
    ...overrides,
  }
}

function createEditor(content: JSONContent[] = [{ type: "text", text: "hello world" }]) {
  const element = document.createElement("div")
  document.body.appendChild(element)
  const editor = new Editor({
    element,
    extensions: createEditorExtensions({ placeholder: "Type a message..." }),
    content: { type: "doc", content: [{ type: "paragraph", content }] },
  })
  openEditors.push(editor)
  return editor
}

function childTypes(editor: Editor): string[] {
  return editor.state.doc.firstChild?.content.content.map((node) => node.type.name) ?? []
}

/** Mount the tray inside the editor's drag context, the way the composer does. */
function renderTray(editor: Editor, attachments: PendingAttachment[], onRemove = vi.fn()) {
  return render(
    <ComposerPillDndProvider editor={editor}>
      <PendingAttachments attachments={attachments} onRemove={onRemove} workspaceId="ws_1" />
    </ComposerPillDndProvider>
  )
}

function dragChipIntoEditor(chip: HTMLElement, startX = 10) {
  fireEvent.mouseDown(chip, { button: 0, clientX: startX, clientY: 10 })
  fireEvent.mouseMove(document, { buttons: 1, clientX: startX + 20, clientY: 10 })
  fireEvent.mouseUp(document, { button: 0, clientX: startX + 20, clientY: 10 })
}

describe("tray pill drag", () => {
  it("inserts a reference per drag and leaves the chip in the tray", () => {
    const editor = createEditor()
    vi.spyOn(editor.view, "posAtCoords").mockReturnValue({ pos: 1, inside: -1 })
    renderTray(editor, [attachment()])

    const chip = screen.getByText("screenshot.png")
    dragChipIntoEditor(chip)
    expect(childTypes(editor)).toEqual(["attachmentReference", "text"])

    dragChipIntoEditor(screen.getByText("screenshot.png"))
    expect(childTypes(editor).filter((type) => type === "attachmentReference")).toHaveLength(2)
    // The tray is an inventory, not a queue: the chip survives both drags.
    expect(screen.getByText("screenshot.png")).toBeInTheDocument()

    // Two nodes, one attachment on the wire.
    expect(extractUploadedAttachments(editor.getJSON() as JSONContent)).toEqual([
      { id: "att_1", filename: "screenshot.png", mimeType: "image/png", sizeBytes: 2048 },
    ])
  })

  it("never deletes from the document — a tray drag is an insert, not a move", () => {
    const editor = createEditor([
      { type: "text", text: "hello world" },
      { type: "mention", attrs: { id: "usr_1", slug: "alice", mentionType: "user" } },
    ])
    vi.spyOn(editor.view, "posAtCoords").mockReturnValue({ pos: 1, inside: -1 })
    renderTray(editor, [attachment()])

    dragChipIntoEditor(screen.getByText("screenshot.png"))

    expect(childTypes(editor)).toEqual(["attachmentReference", "text", "mention"])
    expect(editor.view.dom.querySelector(".composer-pill-dragging")).toBeNull()
    expect(editor.view.dom.querySelector(".composer-pill-drop-cursor")).toBeNull()
  })

  it("counts references from the document and follows an added or removed one", () => {
    const editor = createEditor()
    vi.spyOn(editor.view, "posAtCoords").mockReturnValue({ pos: 1, inside: -1 })
    const { rerender } = render(
      <ComposerPillDndProvider editor={editor}>
        <PendingAttachments
          attachments={[attachment()]}
          onRemove={vi.fn()}
          workspaceId="ws_1"
          referenceCounts={countAttachmentReferences(editor.getJSON() as JSONContent)}
        />
      </ComposerPillDndProvider>
    )
    expect(screen.queryByLabelText("2 references in this message")).toBeNull()

    dragChipIntoEditor(screen.getByText("screenshot.png"))
    dragChipIntoEditor(screen.getByText("screenshot.png"))
    const twice = countAttachmentReferences(editor.getJSON() as JSONContent)
    expect(twice.get("att_1")).toBe(2)

    const tray = (counts: ReadonlyMap<string, number>) => (
      <ComposerPillDndProvider editor={editor}>
        <PendingAttachments
          attachments={[attachment()]}
          onRemove={vi.fn()}
          workspaceId="ws_1"
          referenceCounts={counts}
        />
      </ComposerPillDndProvider>
    )
    rerender(tray(twice))
    expect(screen.getByLabelText("2 references in this message")).toHaveTextContent("×2")

    editor.commands.removeAttachmentReferences("att_1")
    rerender(tray(countAttachmentReferences(editor.getJSON() as JSONContent)))
    expect(screen.queryByLabelText("2 references in this message")).toBeNull()
  })
})

describe("drag preview", () => {
  it("mounts the preview under body, clear of any transformed composer ancestor", () => {
    const editor = createEditor()
    vi.spyOn(editor.view, "posAtCoords").mockReturnValue({ pos: 1, inside: -1 })
    // A wrapper carrying a transform is what displaced the ghost: `position:
    // fixed` resolves against it instead of the viewport unless the overlay
    // escapes to body.
    const { container } = render(
      <div style={{ transform: "translateX(0)" }}>
        <ComposerPillDndProvider editor={editor}>
          <PendingAttachments attachments={[attachment()]} onRemove={vi.fn()} workspaceId="ws_1" />
        </ComposerPillDndProvider>
      </div>
    )

    const chip = screen.getByText("screenshot.png")
    fireEvent.mouseDown(chip, { button: 0, clientX: 10, clientY: 10 })
    fireEvent.mouseMove(document, { buttons: 1, clientX: 30, clientY: 10 })

    const preview = screen.getByTestId("composer-pill-drag-preview")
    expect(container.contains(preview)).toBe(false)
    expect(preview.closest("[data-dnd-overlay], body > *")?.parentElement).toBe(document.body)

    fireEvent.mouseUp(document, { button: 0, clientX: 30, clientY: 10 })
  })
})

describe("referenced chip leading slot", () => {
  it("exposes the ×N count with an accessible name, and never at one reference", () => {
    const doc = attachment({ id: "att_2", filename: "notes.txt", mimeType: "text/plain", previewUrl: undefined })
    const once = render(
      <PendingAttachments
        attachments={[doc]}
        onRemove={vi.fn()}
        workspaceId="ws_1"
        referenceCounts={new Map([["att_2", 1]])}
      />
    )
    expect(screen.queryByText("×1")).toBeNull()
    once.unmount()

    render(
      <PendingAttachments
        attachments={[doc]}
        onRemove={vi.fn()}
        workspaceId="ws_1"
        referenceCounts={new Map([["att_2", 2]])}
      />
    )
    expect(screen.getByRole("img", { name: "2 references in this message" })).toHaveTextContent("×2")
  })
})

describe("tray-dragged image label", () => {
  it("stamps the ordinal send would give it, so both references read the same", () => {
    const editor = createEditor()
    vi.spyOn(editor.view, "posAtCoords").mockReturnValue({ pos: 1, inside: -1 })
    const first = attachment({ id: "att_1", filename: "first.png", previewUrl: "blob:preview-1" })
    const second = attachment({ id: "att_2", filename: "second.png", previewUrl: "blob:preview-2" })
    renderTray(editor, [first, second])

    dragChipIntoEditor(screen.getByText("second.png"))

    const inserted = (editor.getJSON() as JSONContent).content?.[0]?.content?.[0]
    expect(inserted?.attrs?.imageIndex).toBe(2)

    // The same attachment pasted as a pill and materialized at send resolves to
    // the same ordinal — one image, one label.
    const materialized = materializePendingAttachmentReferences(editor.getJSON() as JSONContent, [first, second])
    expect(materialized.content?.[0]?.content?.[0]?.attrs?.imageIndex).toBe(2)
  })
})

describe("attachment delete cascade", () => {
  it("removes every reference to the deleted attachment and leaves the others", () => {
    const editor = createEditor()
    vi.spyOn(editor.view, "posAtCoords").mockReturnValue({ pos: 1, inside: -1 })
    renderTray(editor, [attachment(), attachment({ id: "att_2", filename: "notes.txt", mimeType: "text/plain" })])

    dragChipIntoEditor(screen.getByText("screenshot.png"))
    dragChipIntoEditor(screen.getByText("screenshot.png"))
    dragChipIntoEditor(screen.getByText("notes.txt"))
    expect(countAttachmentReferences(editor.getJSON() as JSONContent)).toEqual(
      new Map([
        ["att_1", 2],
        ["att_2", 1],
      ])
    )

    expect(editor.commands.removeAttachmentReferences("att_1")).toBe(true)
    expect(countAttachmentReferences(editor.getJSON() as JSONContent)).toEqual(new Map([["att_2", 1]]))
    expect(editor.commands.removeAttachmentReferences("att_1")).toBe(false)
  })

  it("cascades across the temp→server id flip", () => {
    const editor = createEditor([])
    editor.commands.insertAttachmentReferences([
      {
        id: "temp_1",
        filename: "screenshot.png",
        mimeType: "image/png",
        sizeBytes: 2048,
        status: "uploading",
        imageIndex: null,
        error: null,
      },
    ])
    editor.commands.updateAttachmentReference("temp_1", { id: "att_1", status: "uploaded" })
    expect(countAttachmentReferences(editor.getJSON() as JSONContent).get("att_1")).toBe(1)

    // The chip's id flipped with the node's, so the delete the tray issues carries
    // the server id and still finds the reference it created under a temp one.
    expect(editor.commands.removeAttachmentReferences("att_1")).toBe(true)
    expect(countAttachmentReferences(editor.getJSON() as JSONContent).size).toBe(0)
  })
})

describe("referenced chip highlight", () => {
  const highlighted = (editor: Editor) =>
    [...editor.view.dom.querySelectorAll(".composer-pill-highlighted")].map((element) =>
      element.getAttribute("data-id")
    )

  /** Two references to att_1 and one to att_2, dropped in from the tray. */
  function trayWithReferences() {
    const editor = createEditor()
    vi.spyOn(editor.view, "posAtCoords").mockReturnValue({ pos: 1, inside: -1 })
    const notes = attachment({ id: "att_2", filename: "notes.txt", mimeType: "text/plain" })
    renderTray(editor, [attachment(), notes])
    dragChipIntoEditor(screen.getByText("screenshot.png"))
    dragChipIntoEditor(screen.getByText("screenshot.png"))
    dragChipIntoEditor(screen.getByText("notes.txt"))
    return editor
  }

  it("highlights only the dragged attachment's references, and clears them on drop", () => {
    const editor = trayWithReferences()
    expect(highlighted(editor)).toEqual([])

    const chip = screen.getByText("screenshot.png")
    fireEvent.mouseDown(chip, { button: 0, clientX: 10, clientY: 10 })
    fireEvent.mouseMove(document, { buttons: 1, clientX: 30, clientY: 10 })
    expect(highlighted(editor)).toEqual(["att_1", "att_1"])

    fireEvent.mouseUp(document, { button: 0, clientX: 30, clientY: 10 })
    expect(highlighted(editor)).toEqual([])
  })
})

describe("a second editor inside the composer's drag host", () => {
  function composerTree(first: Editor | null, second: Editor | null) {
    return (
      <ComposerPillDndHost>
        <PendingAttachments attachments={[attachment()]} onRemove={vi.fn()} workspaceId="ws_1" />
        <ComposerPillDndProvider editor={first} />
        {second && <ComposerPillDndProvider editor={second} />}
      </ComposerPillDndHost>
    )
  }

  function renderComposerWith(first: Editor, second: Editor | null) {
    return render(composerTree(first, second))
  }

  it("leaves the tray drag working after the nested editor unmounts", () => {
    const first = createEditor()
    const second = createEditor()
    vi.spyOn(first.view, "posAtCoords").mockReturnValue({ pos: 1, inside: -1 })
    vi.spyOn(second.view, "posAtCoords").mockReturnValue({ pos: 1, inside: -1 })

    const { rerender } = renderComposerWith(first, second)
    rerender(composerTree(first, null))

    dragChipIntoEditor(screen.getByText("screenshot.png"))

    expect(childTypes(first)).toEqual(["attachmentReference", "text"])
  })
})

describe("send with a doubly referenced attachment", () => {
  it("materializes both references to one attachment without consuming it twice", () => {
    const reference: JSONContent = {
      type: "attachmentReference",
      attrs: {
        id: "att_1",
        filename: "screenshot.png",
        mimeType: "image/png",
        sizeBytes: 2048,
        status: "uploaded",
        imageIndex: null,
        error: null,
      },
    }
    const content: JSONContent = { type: "doc", content: [{ type: "paragraph", content: [reference, reference] }] }

    const materialized = materializePendingAttachmentReferences(content, [attachment()])

    expect(materialized.content).toHaveLength(1)
    expect(materialized.content?.[0]?.content?.map((node) => node.attrs?.imageIndex)).toEqual([1, 1])
  })
})
