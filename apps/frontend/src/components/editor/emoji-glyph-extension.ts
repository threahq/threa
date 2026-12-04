import { Extension } from "@tiptap/core"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { countEmojiOnly, emojiRuns } from "@/lib/jumbo-emoji"
import { EmojiPluginKey } from "./triggers/emoji-extension"

export const EMOJI_GLYPH_CLASS = "text-[2rem] leading-tight"

/** Set with `tr.setMeta(EmojiGlyphPluginKey, max)`: the most emoji a draft may hold and still show large, or null for never. */
export const EmojiGlyphPluginKey = new PluginKey<number | null>("emojiGlyph")

type ToEmoji = (shortcode: string) => string | null
type Range = { from: number; to: number }

function activeShortcode(state: EditorState): Range | null {
  const suggestion = EmojiPluginKey.getState(state) as { active?: boolean; range?: Range } | undefined
  return suggestion?.active && suggestion.range ? suggestion.range : null
}

// Mirrors how the sent message is judged (countEmojiOnly on its markdown), except that a
// shortcode still being typed is not text yet, so the emoji beside it stay large.
function isEmojiOnlyDraft(doc: ProseMirrorNode, shortcode: Range | null, max: number, toEmoji: ToEmoji): boolean {
  let text = ""
  let plain = true
  doc.descendants((node, pos, parent, index) => {
    if (!plain) return false
    if (node.type.name === "paragraph") {
      text += "\n"
      return
    }
    // A line break sends as `\` + newline, which is text, unless it ends the paragraph and is dropped.
    if (node.type.name === "hardBreak" && parent && index === parent.childCount - 1) return
    if (node.type.name === "emoji" && node.marks.length === 0) {
      text += `:${node.attrs.shortcode}:`
      return
    }
    if (!node.isText || node.marks.length > 0) {
      plain = false
      return false
    }
    const value = node.text ?? ""
    if (!shortcode || shortcode.to <= pos || shortcode.from >= pos + value.length) {
      text += value
      return
    }
    text += value.slice(0, Math.max(0, shortcode.from - pos)) + value.slice(shortcode.to - pos)
  })
  if (!plain) return false
  const count = countEmojiOnly(text, toEmoji)
  return count !== null && count <= max
}

function jumboDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === "emoji") {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: EMOJI_GLYPH_CLASS }))
      return
    }
    if (!node.isText) return
    for (const { from, to } of emojiRuns(node.text ?? "")) {
      decorations.push(Decoration.inline(pos + from, pos + to, { class: EMOJI_GLYPH_CLASS }))
    }
  })
  return DecorationSet.create(doc, decorations)
}

/** Shows an emoji-only draft at the size it sends at; the text beside it never changes size. */
export const EmojiGlyphExtension = Extension.create<{ toEmoji: ToEmoji }>({
  name: "emojiGlyph",

  addOptions() {
    return { toEmoji: () => null }
  },

  addProseMirrorPlugins() {
    const { toEmoji } = this.options
    let last: { doc: ProseMirrorNode; from?: number; to?: number; max: number | null; set: DecorationSet } | null = null
    return [
      new Plugin<number | null>({
        key: EmojiGlyphPluginKey,
        state: {
          init: () => null,
          apply: (tr, max) => {
            const next = tr.getMeta(EmojiGlyphPluginKey) as number | null | undefined
            return next === undefined ? max : next
          },
        },
        props: {
          decorations(state) {
            const max = EmojiGlyphPluginKey.getState(state) ?? null
            const shortcode = activeShortcode(state)
            if (
              last?.doc === state.doc &&
              last.max === max &&
              last.from === shortcode?.from &&
              last.to === shortcode?.to
            ) {
              return last.set
            }
            const set =
              max !== null && isEmojiOnlyDraft(state.doc, shortcode, max, toEmoji)
                ? jumboDecorations(state.doc)
                : DecorationSet.empty
            last = { doc: state.doc, from: shortcode?.from, to: shortcode?.to, max, set }
            return set
          },
        },
      }),
    ]
  },
})
