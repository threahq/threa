import { Extension, type Editor } from "@tiptap/core"
import { DOC_FRAGMENT } from "@threahq/types"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import {
  AllSelection,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state"
import { ReplaceStep } from "@tiptap/pm/transform"
import type { EditorView } from "@tiptap/pm/view"
import * as Y from "yjs"
import { defaultDeleteFilter, defaultProtectedNodes, ySyncPluginKey } from "y-prosemirror"
import { BLOCK_HIGHLIGHT_MS } from "./doc-block-landing-extension"
import { MathEditingKey } from "./math-extension"

export const UNDO_PAUSE_MS = 1000

export type HistoryDirection = "undo" | "redo"

type EditKind = "typing" | "erasing" | "newline" | "formula" | "action"

interface Edit {
  kind: EditKind
  from: number
  to: number
  startsWord: boolean
  startsSentence: boolean
  isBlank: boolean
}

interface OpenStep {
  kind: EditKind
  awaitsWord: boolean
  caret: number
  at: number
}

interface StepState {
  open: OpenStep | null
  startsStep: boolean
}

const DocHistoryPluginKey = new PluginKey<StepState>("docHistory")

const ONE_WORD_AT_MOST = /^\s*\S*\s*$/u
const WORD_BREAK_BEFORE = /(^|[\s\ufffc。！？])$/u
const SENTENCE_END_BEFORE = /(\p{Sentence_Terminal}[\p{Pe}\p{Pf}"']*\s+|[。！？])$/u

function textBefore(doc: ProseMirrorNode, pos: number): string {
  const $pos = doc.resolve(pos)
  return $pos.parent.textBetween(0, $pos.parentOffset, undefined, "\ufffc")
}

function isNewline(steps: readonly ReplaceStep[]): boolean {
  const { from, to, slice } = steps[0]
  if (from !== to || steps.some((step) => step.slice.content.textBetween(0, step.slice.content.size) !== ""))
    return false
  return (slice.openStart > 0 && slice.openEnd > 0) || slice.content.firstChild?.type.name === "hardBreak"
}

function readEdit(tr: Transaction, before: EditorState): Edit {
  const action: Edit = { kind: "action", from: 0, to: 0, startsWord: true, startsSentence: true, isBlank: false }
  if (tr.getMeta(MathEditingKey)) return { ...action, kind: "formula" }
  const steps = tr.steps.filter((step) => step instanceof ReplaceStep)
  if (steps.length !== tr.steps.length) return action
  const { from, to, slice } = steps[0]
  const { empty } = before.selection
  if (empty && isNewline(steps)) return { ...action, kind: "newline", from, to, isBlank: true }
  if (steps.length > 1) return action

  if (slice.size === 0) {
    if (!empty) return action
    return {
      kind: "erasing",
      from,
      to,
      startsWord: WORD_BREAK_BEFORE.test(textBefore(before.doc, to)),
      startsSentence: false,
      isBlank: false,
    }
  }

  if (!slice.content.content.every((node) => node.isText)) return action
  const text = slice.content.textBetween(0, slice.content.size)
  if (text === "\n") return { ...action, kind: "newline", from, to, isBlank: true }
  if (!ONE_WORD_AT_MOST.test(text)) return action
  const lineBefore = textBefore(before.doc, from)
  const fresh = from === to
  const word = text.trimStart()
  const gap = text.slice(0, text.length - word.length)
  return {
    kind: "typing",
    from,
    to,
    startsWord: fresh && WORD_BREAK_BEFORE.test(lineBefore + gap),
    startsSentence: fresh && word !== "" && SENTENCE_END_BEFORE.test(lineBefore + gap),
    isBlank: word === "",
  }
}

function reachesCaret(doc: ProseMirrorNode, { from, to }: Edit, caret: number): boolean {
  if (from <= caret && to >= caret) return true
  return !/\s/u.test(doc.textBetween(Math.min(to, caret), Math.max(from, caret), " ", " "))
}

function continuesStep(open: OpenStep | null, edit: Edit, before: EditorState, at: number): boolean {
  if (open?.kind === "formula" && edit.kind === "formula") return true
  if (!open || !before.selection.empty || open.kind === "action" || !reachesCaret(before.doc, edit, open.caret))
    return false
  if (open.awaitsWord) return edit.kind === "typing"
  if (edit.kind !== open.kind && !(open.kind === "erasing" && edit.kind === "typing" && !edit.startsWord)) return false
  if (!edit.startsWord) return true
  return !edit.startsSentence && at - open.at < UNDO_PAUSE_MS
}

function nextStepState(tr: Transaction, state: StepState, before: EditorState, isPasteOrDrop: boolean): StepState {
  const caret = tr.selection.head
  const synced = tr.getMeta(ySyncPluginKey) as { isUndoRedoOperation?: boolean } | undefined
  if (synced?.isUndoRedoOperation) return { open: null, startsStep: false }
  if (tr.getMeta("appendedTransaction") || synced || tr.getMeta("addToHistory") === false) {
    return { open: state.open && { ...state.open, caret }, startsStep: state.startsStep && !synced }
  }
  if (!tr.docChanged) {
    const stayed = tr.selection.empty && caret === state.open?.caret
    return { open: stayed ? state.open : null, startsStep: false }
  }

  const edit = readEdit(tr, before)
  if (isPasteOrDrop) edit.kind = "action"
  const startsStep = !continuesStep(state.open, edit, before, tr.time)
  return {
    open: { kind: edit.kind, awaitsWord: startsStep && edit.isBlank, caret, at: tr.time },
    startsStep,
  }
}

interface ChangedRange {
  from: number
  to: number
  movedText: boolean
}

function changedRange(before: ProseMirrorNode, after: ProseMirrorNode): ChangedRange | null {
  const from = before.content.findDiffStart(after.content)
  const end = before.content.findDiffEnd(after.content)
  if (from === null || !end) return null
  const overlap = Math.max(0, from - Math.min(end.a, end.b))
  const to = end.b + overlap
  const text = (doc: ProseMirrorNode, until: number) => doc.textBetween(from, until, "\n", "\ufffc")
  return {
    from,
    to,
    movedText: before.content.size !== after.content.size || text(before, end.a + overlap) !== text(after, to),
  }
}

function elementAt(view: EditorView, pos: number): Element | null {
  const node = view.nodeDOM(pos) ?? view.domAtPos(pos).node
  return node instanceof Element ? node : node.parentElement
}

function isScrolledOut(element: Element): boolean {
  let scroller = element.parentElement
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
  if (!scroller) return false
  const box = element.getBoundingClientRect()
  const visible = scroller.getBoundingClientRect()
  return box.bottom <= visible.top || box.top >= visible.bottom
}

function showChange(view: EditorView, before: ProseMirrorNode): void {
  const { doc, tr } = view.state
  const change = changedRange(before, doc)
  if (!change) return
  const caret = change.movedText ? Selection.near(doc.resolve(change.to), -1) : null
  const target = elementAt(view, caret?.head ?? change.from)
  const wasScrolledOut = target !== null && isScrolledOut(target)
  if (caret) view.dispatch(tr.setSelection(caret).setMeta("addToHistory", false).scrollIntoView())
  if (!target || !wasScrolledOut) return
  target.scrollIntoView({ block: "center" })
  target.animate([{ backgroundColor: "hsl(var(--primary) / 0.15)" }, { backgroundColor: "transparent" }], {
    duration: BLOCK_HIGHLIGHT_MS,
    easing: "ease-out",
  })
}

function seedEmptyDoc(state: EditorState, ydoc: Y.Doc, fragment: Y.XmlFragment): void {
  if (fragment.length > 0) return
  const { binding } = ySyncPluginKey.getState(state) as { binding: { mux: (run: () => void) => void } }
  binding.mux(() => ydoc.transact(() => fragment.insert(0, [new Y.XmlElement("paragraph")]), DocHistoryPluginKey))
}

function releaseSelectedNode(view: EditorView): void {
  const { doc, selection, tr } = view.state
  if (!(selection instanceof NodeSelection)) return
  const $end = selection.$to
  const caret = Selection.findFrom($end, 1, true) ?? Selection.findFrom($end, -1, true) ?? new AllSelection(doc)
  view.dispatch(tr.setSelection(caret).setMeta("addToHistory", false))
}

interface DocHistoryOptions {
  ydoc: Y.Doc | null
}

interface DocHistoryStorage {
  manager: Y.UndoManager | null
}

declare module "@tiptap/core" {
  interface Storage {
    docHistory: DocHistoryStorage
  }
}

export function stepDocHistory(editor: Editor, direction: HistoryDirection): boolean {
  const { manager } = editor.storage.docHistory
  if (!manager || !editor.isEditable || !canStepDocHistory(editor, direction)) return false
  releaseSelectedNode(editor.view)
  const before = editor.state.doc
  if (!manager[direction]()) return false
  showChange(editor.view, before)
  return true
}

export function canStepDocHistory(editor: Editor, direction: HistoryDirection): boolean {
  const { manager } = editor.storage.docHistory
  if (!manager) return false
  return direction === "undo" ? manager.canUndo() : manager.canRedo()
}

const HISTORY_INPUTS: Partial<Record<string, HistoryDirection>> = { historyUndo: "undo", historyRedo: "redo" }

export const DocHistory = Extension.create<DocHistoryOptions, DocHistoryStorage>({
  name: "docHistory",
  priority: 1000,

  addOptions() {
    return { ydoc: null }
  },

  addStorage() {
    return { manager: null }
  },

  addProseMirrorPlugins() {
    const { ydoc } = this.options
    if (!ydoc) throw new Error("DocHistory needs the Y.Doc it steps through")
    const { editor } = this
    const fragment = ydoc.getXmlFragment(DOC_FRAGMENT)
    const manager = new Y.UndoManager(fragment, {
      captureTimeout: Number.POSITIVE_INFINITY,
      trackedOrigins: new Set([ySyncPluginKey]),
      deleteFilter: (item) => defaultDeleteFilter(item, defaultProtectedNodes),
      captureTransaction: (transaction) => transaction.meta.get("addToHistory") !== false,
    })
    this.storage.manager = manager

    let isPasteOrDrop = false
    const markAction = () => {
      isPasteOrDrop = true
      queueMicrotask(() => {
        isPasteOrDrop = false
      })
      return false
    }

    return [
      new Plugin<StepState>({
        key: DocHistoryPluginKey,
        state: {
          init: () => ({ open: null, startsStep: false }),
          apply: (tr, state, before) => nextStepState(tr, state, before, isPasteOrDrop),
        },
        view: () => ({
          update: (view, prev) => {
            if (view.state === prev || !DocHistoryPluginKey.getState(view.state)?.startsStep) return
            seedEmptyDoc(view.state, ydoc, fragment)
            manager.stopCapturing()
          },
        }),
        props: {
          handleDOMEvents: {
            paste: markAction,
            drop: markAction,
            beforeinput: (_view, event) => {
              const direction = HISTORY_INPUTS[event.inputType]
              if (!direction) return false
              event.preventDefault()
              stepDocHistory(editor, direction)
              return true
            },
          },
        },
      }),
    ]
  },

  addKeyboardShortcuts() {
    return {
      "Mod-z": ({ editor }) => stepDocHistory(editor, "undo"),
      "Mod-y": ({ editor }) => stepDocHistory(editor, "redo"),
      "Shift-Mod-z": ({ editor }) => stepDocHistory(editor, "redo"),
    }
  },

  onDestroy() {
    this.storage.manager?.destroy()
  },
})
