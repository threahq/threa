import { Extension, type Editor } from "@tiptap/core"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import { carriesAttachment } from "@/components/panes/pane-drop"

const FileDropCaretKey = new PluginKey<number | null>("fileDropCaret")

function setCaret(view: EditorView, pos: number | null) {
  if (FileDropCaretKey.getState(view.state) === pos) return
  view.dispatch(view.state.tr.setMeta(FileDropCaretKey, pos))
}

function hide(view: EditorView) {
  setCaret(view, null)
  return false
}

function caret() {
  const node = document.createElement("span")
  node.className = "composer-pill-drop-cursor"
  node.setAttribute("aria-hidden", "true")
  node.dataset.testid = "file-drop-caret"
  return node
}

/** Puts the selection where the drop fell, under the caret {@link FileDropCaret} drew. */
export function focusDropPoint(editor: Editor, event: DragEvent) {
  const at = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })
  // focus(0) would read as "keep the selection", so the selection is set on its own.
  if (at) editor.chain().setTextSelection(at.pos).focus().run()
}

/** Where the caret goes for a drag at `event`; none inside code, where a file lands after the block. */
function caretAt(view: EditorView, event: DragEvent): number | null {
  const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
  if (!at || view.state.doc.resolve(at.pos).parent.type.spec.code) return null
  return at.pos
}

interface FileDropCaretOptions {
  /** Whether a drop would take the files; an editor that can't upload shows no caret. */
  takesFiles: () => boolean
}

/** Marks where files dragged over the text will land, with the caret a dragged pill shows. */
export const FileDropCaret = Extension.create<FileDropCaretOptions>({
  name: "fileDropCaret",
  addOptions: () => ({ takesFiles: () => false }),
  addProseMirrorPlugins() {
    const { takesFiles } = this.options
    return [
      new Plugin({
        key: FileDropCaretKey,
        state: {
          init: () => null,
          apply: (tr, pos: number | null) => {
            const next = tr.getMeta(FileDropCaretKey) as number | null | undefined
            if (next !== undefined) return next
            return pos === null ? null : tr.mapping.map(pos)
          },
        },
        props: {
          decorations: (state) => {
            const pos = FileDropCaretKey.getState(state)
            if (pos == null) return null
            return DecorationSet.create(state.doc, [
              Decoration.widget(pos, caret, { key: "file-drop-caret", side: 1, ignoreSelection: true }),
            ])
          },
          handleDOMEvents: {
            dragover: (view, event) => {
              if (!event.dataTransfer || !carriesAttachment(event.dataTransfer) || !view.editable || !takesFiles()) {
                return false
              }
              setCaret(view, caretAt(view, event))
              return false
            },
            dragleave: (view, event) => {
              if (!view.dom.contains(event.relatedTarget as Node | null)) setCaret(view, null)
              return false
            },
            drop: hide,
            dragend: hide,
          },
        },
      }),
    ]
  },
})
