import { Extension } from "@tiptap/core"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"

interface DictationPreviewState {
  text: string
  freshFrom: number
}

export const DictationPreviewPluginKey = new PluginKey<DictationPreviewState>("dictationPreview")

function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length)
  let i = 0
  while (i < max && a[i] === b[i]) i++
  return i
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    dictationPreview: {
      setDictationPreview: (text: string) => ReturnType
    }
  }
}

export const DictationPreview = Extension.create({
  name: "dictationPreview",

  addCommands() {
    return {
      setDictationPreview:
        (text: string) =>
        ({ tr, dispatch }) => {
          dispatch?.(tr.setMeta(DictationPreviewPluginKey, text))
          return true
        },
    }
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<DictationPreviewState>({
        key: DictationPreviewPluginKey,
        state: {
          init: () => ({ text: "", freshFrom: 0 }),
          apply(tr, value) {
            const meta = tr.getMeta(DictationPreviewPluginKey)
            if (typeof meta !== "string" || meta === value.text) return value
            return { text: meta, freshFrom: commonPrefixLength(value.text, meta) }
          },
        },
        props: {
          decorations(state) {
            const preview = DictationPreviewPluginKey.getState(state)
            if (!preview?.text) return null
            const { text, freshFrom } = preview
            const widget = Decoration.widget(
              state.selection.to,
              () => {
                const span = document.createElement("span")
                span.className = "dictation-preview-ghost"
                const settled = text.slice(0, freshFrom)
                const fresh = text.slice(freshFrom)
                if (settled) span.append(settled)
                if (fresh) {
                  const freshSpan = document.createElement("span")
                  freshSpan.className = "dictation-preview-ghost__fresh"
                  freshSpan.textContent = fresh
                  span.appendChild(freshSpan)
                }
                return span
              },
              { side: 1, ignoreSelection: true, key: `dictation-${text}` }
            )
            return DecorationSet.create(state.doc, [widget])
          },
        },
      }),
    ]
  },
})
