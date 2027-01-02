import { act, render, screen, waitFor } from "@testing-library/react"
import { EditorContent, useEditor, type Editor } from "@tiptap/react"
import { expect, it } from "vitest"
import { createEditorExtensions } from "./editor-extensions"

let editor: Editor

function Harness() {
  editor = useEditor({
    extensions: createEditorExtensions({ placeholder: "Type a message..." }),
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "math", attrs: { tex: "x^2", display: false } }] }],
    },
  })
  return <EditorContent editor={editor} />
}

it("should show the equation's source when its editor opens, and hide it once committed", async () => {
  render(<Harness />)
  expect(screen.queryByDisplayValue("x^2")).toBeNull()

  act(() => void editor.commands.openMathEditor(1, "end"))
  const source = await screen.findByDisplayValue("x^2")

  act(() => void editor.commands.commitMath(1, { tex: "x^3", display: false }, "after"))
  await waitFor(() => expect(source).not.toBeInTheDocument())
})
