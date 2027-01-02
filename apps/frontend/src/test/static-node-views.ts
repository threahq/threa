import type { Editor } from "@tiptap/core"

export function drawNodesWithoutReact(editor: Editor) {
  editor.view.setProps({ nodeViews: {} })
}
