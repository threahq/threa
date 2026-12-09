import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { stringifyTokenStyle } from "shiki"
import { PLAINTEXT_LANGUAGE_ID, normalizeCodeLanguage } from "@threahq/types"
import { loadCodeLanguage, tryTokenizeSync } from "@/lib/markdown/highlighter"
import { diffRange } from "./diff-range"

const LANGUAGE_LOADED = "languageLoaded"
const FLUSH = "flush"

const HIGHLIGHT_DELAY_MS = 150

const MAX_HIGHLIGHT_CHARS = 10_000

interface HighlightState {
  decorations: DecorationSet
  dirty: { from: number; to: number } | null
}

export const codeBlockHighlightKey = new PluginKey<HighlightState>("codeBlockHighlight")

export function codeBlockHighlightPlugin(nodeName: string): Plugin<HighlightState> {
  const requested = new Set<string>()
  let view: EditorView | null = null
  let flushTimer: ReturnType<typeof setTimeout> | undefined

  function requestLanguage(language: string) {
    if (requested.has(language)) return
    requested.add(language)
    void loadCodeLanguage(language).then((loaded) => {
      if (loaded && view) view.dispatch(view.state.tr.setMeta(codeBlockHighlightKey, LANGUAGE_LOADED))
    })
  }

  function blockDecorations(node: ProseMirrorNode, pos: number): Decoration[] {
    const language = normalizeCodeLanguage(node.attrs.language as string | null)
    const code = node.textContent
    if (language === PLAINTEXT_LANGUAGE_ID || code === "" || code.length > MAX_HIGHLIGHT_CHARS) return []
    const lines = tryTokenizeSync(code, language)
    if (!lines) {
      requestLanguage(language)
      return []
    }
    return lines.flat().flatMap((token) => {
      const style = token.htmlStyle ? stringifyTokenStyle(token.htmlStyle) : ""
      const from = pos + 1 + token.offset
      return style ? [Decoration.inline(from, from + token.content.length, { style })] : []
    })
  }

  function redecorate(set: DecorationSet, doc: ProseMirrorNode, from: number, to: number): DecorationSet {
    const stale: Decoration[] = []
    const fresh: Decoration[] = []
    doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isTextblock) return true
      stale.push(...set.find(pos, pos + node.nodeSize))
      if (node.type.name === nodeName) fresh.push(...blockDecorations(node, pos))
      return false
    })
    return set.remove(stale).add(doc, fresh)
  }

  return new Plugin<HighlightState>({
    key: codeBlockHighlightKey,
    state: {
      init: (_config, state) => ({
        decorations: redecorate(DecorationSet.empty, state.doc, 0, state.doc.content.size),
        dirty: null,
      }),
      apply(tr, { decorations, dirty }) {
        const meta = tr.getMeta(codeBlockHighlightKey)
        if (meta === LANGUAGE_LOADED) {
          return { decorations: redecorate(decorations, tr.doc, 0, tr.doc.content.size), dirty: null }
        }
        if (meta === FLUSH && dirty) {
          return { decorations: redecorate(decorations, tr.doc, dirty.from, dirty.to), dirty: null }
        }
        if (!tr.docChanged) return { decorations, dirty }
        const { from, to, mapping } = diffRange(tr.before, tr.doc)
        const changed = dirty
          ? { from: Math.min(from, mapping.map(dirty.from, -1)), to: Math.max(to, mapping.map(dirty.to)) }
          : { from, to }
        return { decorations: decorations.map(mapping, tr.doc), dirty: changed }
      },
    },
    props: {
      decorations: (state) => codeBlockHighlightKey.getState(state)?.decorations,
    },
    view(editorView) {
      view = editorView
      return {
        update(updated, prevState) {
          const { dirty } = codeBlockHighlightKey.getState(updated.state)!
          if (!dirty || updated.state.doc === prevState.doc) return
          clearTimeout(flushTimer)
          flushTimer = setTimeout(() => {
            if (view) view.dispatch(view.state.tr.setMeta(codeBlockHighlightKey, FLUSH))
          }, HIGHLIGHT_DELAY_MS)
        },
        destroy() {
          clearTimeout(flushTimer)
          view = null
        },
      }
    },
  })
}
