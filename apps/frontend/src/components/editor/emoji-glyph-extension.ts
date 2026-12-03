import { Extension } from "@tiptap/core"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { emojiRuns } from "@/lib/jumbo-emoji"

// Zero line height keeps the larger glyph from growing its line, so typing an
// emoji next to text, or text next to an emoji, never changes the composer's height.
export const EMOJI_GLYPH_CLASS = "text-[1.5em] leading-[0] align-[-0.1em]"

function emojiDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") return false
    if (!node.isText || node.marks.some((mark) => mark.type.name === "code")) return
    for (const { from, to } of emojiRuns(node.text ?? "")) {
      decorations.push(Decoration.inline(pos + from, pos + to, { class: EMOJI_GLYPH_CLASS }))
    }
  })
  return DecorationSet.create(doc, decorations)
}

/** Draws emoji in the composer a size up from the text around them, like Slack, without changing the line height. */
export const EmojiGlyphExtension = Extension.create({
  name: "emojiGlyph",

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: new PluginKey("emojiGlyph"),
        state: {
          init: (_, state) => emojiDecorations(state.doc),
          apply: (tr, decorations) => (tr.docChanged ? emojiDecorations(tr.doc) : decorations),
        },
        props: {
          decorations(state) {
            return this.getState(state)
          },
        },
      }),
    ]
  },
})
