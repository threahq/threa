import { afterEach, describe, expect, it } from "vitest"
import { Editor, type JSONContent } from "@tiptap/core"
import { DOC_FRAGMENT } from "@threahq/types"
import { getThreaSchema } from "@threahq/prosemirror/schema"
import { prosemirrorJSONToYDoc } from "y-prosemirror"
import { createDocumentExtensions, createEditorExtensions } from "./editor-extensions"
import { stampNodeAttrs } from "./stamp-node-attrs"

const LINK_DOC: JSONContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "inAppLink", attrs: { url: "/w/ws_1/s/stream_1", streamId: "stream_1", name: "" } }],
    },
  ],
}

const editors: Editor[] = []

function mount(editor: Editor): Editor {
  editors.push(editor)
  return editor
}

function stampLinkName(editor: Editor): void {
  let linkPos = -1
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "inAppLink") linkPos = pos
  })
  stampNodeAttrs({ editor, getPos: () => linkPos }, "inAppLink", { name: "general" })
}

function linkName(editor: Editor): unknown {
  return editor.state.doc.firstChild?.firstChild?.attrs.name
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy()
})

describe("stampNodeAttrs", () => {
  it("stamps the resolved name onto a composer's node", () => {
    const editor = mount(new Editor({ extensions: createEditorExtensions({ placeholder: "" }), content: LINK_DOC }))

    stampLinkName(editor)

    expect(linkName(editor)).toBe("general")
  })

  it("should leave the doc untouched when the editor is bound to a Yjs doc", () => {
    const ydoc = prosemirrorJSONToYDoc(getThreaSchema(), LINK_DOC, DOC_FRAGMENT)
    const editor = mount(
      new Editor({
        element: document.createElement("div"),
        extensions: createDocumentExtensions({ ydoc, awareness: null }),
      })
    )
    let ydocUpdates = 0
    ydoc.on("update", () => ydocUpdates++)

    stampLinkName(editor)

    expect({ name: linkName(editor), ydocUpdates }).toEqual({ name: "", ydocUpdates: 0 })
  })
})
