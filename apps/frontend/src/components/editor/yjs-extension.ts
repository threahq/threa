import { Extension } from "@tiptap/core"
import { DOC_FRAGMENT } from "@threahq/types"
import { Plugin, type EditorState } from "@tiptap/pm/state"
import type { EditorView } from "@tiptap/pm/view"
import type * as Y from "yjs"
import type { Awareness } from "y-protocols/awareness"
import {
  defaultCursorBuilder,
  redo,
  undo,
  yCursorPlugin,
  ySyncPlugin,
  ySyncPluginKey,
  yUndoPlugin,
} from "y-prosemirror"

const localUserIdOf = (awareness: Awareness): string | undefined =>
  (awareness.getLocalState()?.user as { userId?: string } | undefined)?.userId

function caretPlugin(awareness: Awareness) {
  return yCursorPlugin(awareness, {
    awarenessStateFilter: (localClientId: number, clientId: number, state: { user?: { userId?: string } }) => {
      const localUserId = localUserIdOf(awareness)
      return localClientId !== clientId && (localUserId === undefined || state.user?.userId !== localUserId)
    },
    cursorBuilder: (user) => {
      const caret = defaultCursorBuilder(user)
      caret.setAttribute("aria-hidden", "true")
      return caret
    },
  })
}

function moveSelectionOutOfRemoteCaret(view: EditorView): void {
  const selection = document.getSelection()
  if (!selection?.isCollapsed) return
  const { anchorNode } = selection
  const anchor = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement
  const caret = anchor?.closest(".ProseMirror-yjs-cursor")
  if (!caret) return
  const { node, offset } = view.domAtPos(view.posAtDOM(caret, 0), -1)
  selection.collapse(node, offset)
}

const sameCaret = (a: EditorState, b: EditorState): boolean =>
  a.selection.empty &&
  b.selection.empty &&
  a.selection.$head.parentOffset === b.selection.$head.parentOffset &&
  a.selection.$head.parent.textContent === b.selection.$head.parent.textContent

function keepStoredMarksPlugin() {
  return new Plugin({
    appendTransaction: (transactions, oldState, newState) => {
      if (!oldState.storedMarks || newState.storedMarks || !sameCaret(oldState, newState)) return null
      if (!transactions.some((tr) => tr.getMeta(ySyncPluginKey)?.isChangeOrigin)) return null
      return newState.tr.setStoredMarks(oldState.storedMarks).setMeta("addToHistory", false)
    },
  })
}

const HISTORY_INPUT_COMMANDS: Partial<Record<string, typeof undo>> = { historyUndo: undo, historyRedo: redo }

interface YjsCollaborationOptions {
  ydoc: Y.Doc | null
  awareness: Awareness | null
}

export const YjsCollaboration = Extension.create<YjsCollaborationOptions>({
  name: "yjsCollaboration",

  addOptions() {
    return { ydoc: null, awareness: null }
  },

  addProseMirrorPlugins() {
    const { ydoc, awareness } = this.options
    if (!ydoc) throw new Error("YjsCollaboration needs the Y.Doc it binds to")
    return [
      ySyncPlugin(ydoc.getXmlFragment(DOC_FRAGMENT)),
      yUndoPlugin(),
      keepStoredMarksPlugin(),
      ...(awareness ? [caretPlugin(awareness)] : []),
      new Plugin({
        props: {
          handleDOMEvents: {
            mouseup: (view) => {
              moveSelectionOutOfRemoteCaret(view)
              return false
            },
            beforeinput: (view, event) => {
              const command = HISTORY_INPUT_COMMANDS[event.inputType]
              if (!command) return false
              event.preventDefault()
              command(view.state)
              return true
            },
          },
        },
      }),
    ]
  },

  addKeyboardShortcuts() {
    return {
      "Mod-z": ({ editor }) => undo(editor.state),
      "Mod-y": ({ editor }) => redo(editor.state),
      "Shift-Mod-z": ({ editor }) => redo(editor.state),
    }
  },
})
