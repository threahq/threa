import { InputRule } from "@tiptap/core"
import { MathNode } from "@threahq/prosemirror/schema"
import type { Editor } from "@tiptap/core"
import type { Node as ProseMirrorNode, NodeType } from "@tiptap/pm/model"
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { ReactNodeViewRenderer } from "@tiptap/react"
import { updateWithDecorations } from "./update-with-decorations"
import { scanMathSpans } from "@threahq/prosemirror"
import { MathNodeView } from "./math-node-view"

export interface MathAttrs {
  tex: string
  display: boolean
}

export type MathCaretSide = "start" | "end"

export type MathExitSide = "before" | "after"

export interface MathEditingState {
  pos: number
  caret: MathCaretSide
}

export const MathEditingKey = new PluginKey<MathEditingState | null>("mathEditing")

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    math: {
      insertMath: (attrs?: { display?: boolean }) => ReturnType
      openMathEditor: (pos: number, caret?: MathCaretSide) => ReturnType
      setMathDraft: (pos: number, attrs: MathAttrs) => ReturnType
      commitMath: (pos: number, attrs: MathAttrs, exit?: MathExitSide) => ReturnType
    }
  }
}

export const MathExtension = MathNode.extend({
  addCommands() {
    return {
      insertMath:
        (attrs) =>
        ({ state, dispatch }) => {
          const { $from, $to, from, to, empty } = state.selection
          const wrappable = !empty && $from.sameParent($to) && !holdsInlineAtom(state.doc, from, to)
          const tex = wrappable ? state.doc.textBetween(from, to, "\n", "").trim() : ""
          const start = wrappable ? from : to
          if (!dispatch) return true

          const node = this.type.create({ tex, display: attrs?.display === true || tex.includes("\n") })
          const tr = state.tr.replaceWith(start, to, node)
          dispatch(
            tr
              .setSelection(NodeSelection.create(tr.doc, start))
              .setMeta(MathEditingKey, { pos: start, caret: "end" })
              .scrollIntoView()
          )
          return true
        },

      openMathEditor:
        (pos, caret = "end") =>
        ({ state, dispatch }) => {
          if (!this.editor.isEditable) return false
          const node = state.doc.nodeAt(pos)
          if (!node || node.type !== this.type) return false
          if (dispatch) {
            dispatch(
              state.tr.setSelection(NodeSelection.create(state.doc, pos)).setMeta(MathEditingKey, { pos, caret })
            )
          }
          return true
        },

      setMathDraft:
        (pos, attrs) =>
        ({ state, dispatch }) => {
          const node = state.doc.nodeAt(pos)
          if (!node || node.type !== this.type) return false
          if (!dispatch) return true

          const tex = attrs.tex.trim()
          const display = attrs.display || tex.includes("\n")
          if (tex === node.attrs.tex && display === node.attrs.display) return true
          const tr = state.tr.setNodeMarkup(pos, undefined, { tex, display })
          dispatch(
            tr.setSelection(NodeSelection.create(tr.doc, pos)).setMeta(MathEditingKey, MathEditingKey.getState(state))
          )
          return true
        },

      commitMath:
        (pos, attrs, exit = "after") =>
        ({ state, dispatch }) => {
          const node = state.doc.nodeAt(pos)
          if (!node || node.type !== this.type) return false
          if (!dispatch) return true

          const tex = attrs.tex.trim()
          const display = attrs.display || tex.includes("\n")
          const tr = state.tr.setMeta(MathEditingKey, null)
          if (!tex) {
            tr.delete(pos, pos + node.nodeSize)
          } else if (tex !== node.attrs.tex || display !== node.attrs.display) {
            tr.setNodeMarkup(pos, undefined, { tex, display })
          }
          if (state.selection instanceof NodeSelection && state.selection.from === pos) {
            const target = !tex || exit === "before" ? pos : pos + node.nodeSize
            tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(target, tr.doc.content.size))))
          }
          dispatch(tr.scrollIntoView())
          return true
        },
    }
  },

  addKeyboardShortcuts() {
    return {
      ArrowLeft: () => openAdjacentMath(this.editor, this.type, "left"),
      ArrowRight: () => openAdjacentMath(this.editor, this.type, "right"),
    }
  },

  addInputRules() {
    return [
      new InputRule({
        find: /(?:\$|\\\)|\\\])$/,
        handler: ({ state, range, match }) => {
          const $from = state.doc.resolve(range.from)
          const blockStart = $from.start()
          const text = blockText($from.parent, range.from - blockStart) + match[0]
          const span = scanMathSpans(text).find((candidate) => candidate.to === text.length)
          const tex = span?.tex.trim()
          if (!span || !tex) return null
          if (holdsInlineAtom(state.doc, blockStart + span.from, range.to)) return null

          state.tr.replaceWith(
            blockStart + span.from,
            range.to,
            state.schema.nodes.math.create({ tex, display: span.display })
          )
          return undefined
        },
      }),
    ]
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<MathEditingState | null>({
        key: MathEditingKey,
        state: {
          init: () => null,
          apply(tr, value) {
            const meta = tr.getMeta(MathEditingKey) as MathEditingState | null | undefined
            if (meta !== undefined) return meta
            if (value === null) return null
            const mapped = tr.mapping.mapResult(value.pos)
            return mapped.deleted ? null : { pos: mapped.pos, caret: value.caret }
          },
        },
        props: {
          decorations(state) {
            const editing = MathEditingKey.getState(state)
            if (!editing) return null
            const node = state.doc.nodeAt(editing.pos)
            if (!node || node.type.name !== "math") return null
            return DecorationSet.create(state.doc, [
              Decoration.node(
                editing.pos,
                editing.pos + node.nodeSize,
                {},
                { mathEditing: true, mathCaret: editing.caret }
              ),
            ])
          },
        },
      }),
    ]
  },

  addNodeView() {
    return ReactNodeViewRenderer(MathNodeView, { update: updateWithDecorations })
  },
})

function openAdjacentMath(editor: Editor, type: NodeType, direction: "left" | "right"): boolean {
  const { selection } = editor.state
  if (!(selection instanceof TextSelection) || !selection.empty) return false

  const $caret = editor.state.doc.resolve(domCaretPos(editor) ?? selection.from)
  if (direction === "left") {
    const before = $caret.nodeBefore
    if (before?.type !== type) return false
    return editor.commands.openMathEditor($caret.pos - before.nodeSize, "end")
  }

  const after = $caret.nodeAfter
  if (after?.type !== type) return false
  return editor.commands.openMathEditor($caret.pos, "start")
}

function domCaretPos(editor: Editor): number | null {
  const selection = editor.view.dom.ownerDocument.getSelection()
  if (!selection?.isCollapsed || !selection.anchorNode || !editor.view.dom.contains(selection.anchorNode)) return null
  return editor.view.posAtDOM(selection.anchorNode, selection.anchorOffset)
}

export function openSelectedMath(editor: Editor): boolean {
  const { selection } = editor.state
  if (!(selection instanceof NodeSelection) || selection.node.type.name !== "math") return false
  return editor.commands.openMathEditor(selection.from, "end")
}

export function mathEditingState(state: EditorState): MathEditingState | null {
  return MathEditingKey.getState(state) ?? null
}

function blockText(node: ProseMirrorNode, end: number): string {
  return node.textBetween(0, end, "\n", (leaf) => (leaf.type.name === "hardBreak" ? "\n" : "￼"))
}

function holdsInlineAtom(doc: ProseMirrorNode, from: number, to: number): boolean {
  let found = false
  doc.nodesBetween(from, to, (node) => {
    if (node.isLeaf && !node.isText && node.type.name !== "hardBreak") found = true
  })
  return found
}
