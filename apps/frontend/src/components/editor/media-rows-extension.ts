import { Extension } from "@tiptap/core"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { mediaReferenceDisplay } from "./attachment-reference-extension"

const MEDIA_ROW_MAX_COLUMNS = 3

const TABLE_CELLS = new Set(["tableCell", "tableHeader"])

interface MediaRowSpec {
  mediaColumns: number
}

const isInlineMedia =
  (videos: boolean) =>
  (node: ProseMirrorNode): boolean =>
    mediaReferenceDisplay(node, { videos }) === "inline" && node.attrs.status !== "error"

interface MediaRun {
  items: Array<{ from: number; to: number }>
  textBefore: boolean
  textAfter: boolean
}

function mediaRuns(
  doc: ProseMirrorNode,
  isMedia: (node: ProseMirrorNode) => boolean,
  { skipTableCells }: { skipTableCells: boolean }
): MediaRun[] {
  const runs: MediaRun[] = []
  doc.descendants((block, blockPos) => {
    if (skipTableCells && TABLE_CELLS.has(block.type.name)) return false
    if (!block.isTextblock) return true
    let run: MediaRun | null = null
    let textSinceRun = false
    block.forEach((child, offset) => {
      const from = blockPos + 1 + offset
      if (isMedia(child)) {
        run ??= { items: [], textBefore: textSinceRun, textAfter: false }
        run.items.push({ from, to: from + child.nodeSize })
        return
      }
      if (child.isText && !child.text?.trim()) return
      const text = child.type.name !== "hardBreak"
      if (run) {
        run.textAfter = text
        runs.push(run)
        run = null
      }
      textSinceRun = text
    })
    if (run) runs.push(run)
    return false
  })
  return runs
}

export function mediaRowDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []
  for (const { items } of mediaRuns(doc, isInlineMedia(true), { skipTableCells: false })) {
    for (let start = 0; start < items.length; start += MEDIA_ROW_MAX_COLUMNS) {
      const line = items.slice(start, start + MEDIA_ROW_MAX_COLUMNS)
      const spec: MediaRowSpec = { mediaColumns: line.length }
      const attrs = { style: `width: calc((100% - ${line.length} * 0.5rem) / ${line.length}); vertical-align: top` }
      for (const { from, to } of line) decorations.push(Decoration.node(from, to, attrs, spec))
    }
  }
  return DecorationSet.create(doc, decorations)
}

export function mediaLineBreakDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []
  const mark = ({ from, to }: { from: number; to: number }, side: "before" | "after") =>
    decorations.push(Decoration.node(from, to, { class: `media-break-${side}` }, { mediaBreak: side }))
  for (const { items, textBefore, textAfter } of mediaRuns(doc, isInlineMedia(false), { skipTableCells: true })) {
    if (textBefore) mark(items[0], "before")
    if (textAfter) mark(items[items.length - 1], "after")
  }
  return DecorationSet.create(doc, decorations)
}

export function mediaRowColumns(decorations: readonly Decoration[]): number | null {
  for (const decoration of decorations) {
    const columns = (decoration.spec as Partial<MediaRowSpec>).mediaColumns
    if (columns) return columns
  }
  return null
}

function decorationExtension(name: string, build: (doc: ProseMirrorNode) => DecorationSet) {
  const key = new PluginKey<DecorationSet>(name)
  return Extension.create({
    name,
    addProseMirrorPlugins() {
      return [
        new Plugin<DecorationSet>({
          key,
          state: {
            init: (_, state) => build(state.doc),
            apply: (tr, decorations) => (tr.docChanged ? build(tr.doc) : decorations),
          },
          props: {
            decorations: (state) => key.getState(state),
          },
        }),
      ]
    },
  })
}

export const MediaRows = decorationExtension("mediaRows", mediaRowDecorations)

export const MediaLineBreaks = decorationExtension("mediaLineBreaks", mediaLineBreakDecorations)
