import { Extension } from "@tiptap/core"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { emojiSheetClass, emojiTile, getEmojiSheetStatus, subscribeEmojiSheets } from "@/lib/emoji-sheets"
import { countEmojiOnly, emojiRuns, presentedEmoji } from "@/lib/jumbo-emoji"
import { diffRange } from "./diff-range"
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

export const EMOJI_ART_CLASS = "editor-emoji"

export const emojiArtKey = new PluginKey<DecorationSet>("emojiArtDecoration")

const DEVICE_EMOJI = /\p{Emoji_Presentation}|\u{FE0F}/u
let ruler: HTMLCanvasElement | undefined

/**
 * The spacing, in em, that brings a character up to the 1em the tile's box counts on. A device draws an emoji at
 * 1em or more, but one without emoji presentation (`❤`, `©`) comes from whichever text font has it, at any width.
 */
function narrowGlyphSpacing(glyph: string): number {
  if (DEVICE_EMOJI.test(glyph)) return 0
  const context = (ruler ??= document.createElement("canvas")).getContext("2d")
  if (!context) return 0
  context.font = `100px ${getComputedStyle(document.body).fontFamily}`
  return Math.max(0, 1 - context.measureText(glyph).width / 100)
}

function decorateTextblock(block: ProseMirrorNode, pos: number) {
  const decorations: Decoration[] = []
  if (block.type.spec.code || getEmojiSheetStatus() === "failed") return decorations
  block.forEach((child, offset) => {
    if (!child.isText || child.marks.some((mark) => mark.type.spec.code)) return
    const text = child.text ?? ""
    const start = pos + 1 + offset
    for (const { from, to } of presentedEmoji(text)) {
      const glyph = text.slice(from, to)
      const tile = emojiTile(glyph)
      if (!tile) continue
      const spacing = narrowGlyphSpacing(glyph)
      decorations.push(
        Decoration.inline(start + from, start + to, {
          class: `${EMOJI_ART_CLASS} ${emojiSheetClass(tile)}`,
          style: `--emoji-column:${tile.column};--emoji-row:${tile.row}${spacing ? `;--emoji-spacing:${spacing.toFixed(3)}em` : ""}`,
        })
      )
    }
  })
  return decorations
}

function textblocksBetween(doc: ProseMirrorNode, from: number, to: number): Array<[ProseMirrorNode, number]> {
  const blocks: Array<[ProseMirrorNode, number]> = []
  doc.nodesBetween(Math.max(0, from), Math.min(doc.content.size, to), (node, pos) => {
    if (!node.isTextblock) return true
    blocks.push([node, pos])
    return false
  })
  return blocks
}

/**
 * Redraws only the textblocks a transaction changed, so typing in a long document does not rescan it. The rest keeps
 * its decorations through a map of the diff rather than of the steps, which may replace far more than they change.
 */
function updateArt(tr: Transaction, art: DecorationSet): DecorationSet {
  const { from, to, mapping } = diffRange(tr.before, tr.doc)
  let decorations = art.map(mapping, tr.doc)
  for (const [block, pos] of textblocksBetween(tr.doc, from - 1, to + 1)) {
    decorations = decorations
      .remove(decorations.find(pos, pos + block.nodeSize))
      .add(tr.doc, decorateTextblock(block, pos))
  }
  return decorations
}

function buildArt(doc: ProseMirrorNode): DecorationSet {
  return DecorationSet.create(
    doc,
    textblocksBetween(doc, 0, doc.content.size).flatMap(([block, pos]) => decorateTextblock(block, pos))
  )
}

/**
 * Paints each standard emoji as its Noto tile, the one sent messages show, while the document keeps the character.
 * The tile is the background of a class on the emoji's own text, so the caret, IME, copy and serialization never
 * meet an extra node. When the sheets fail this session every editor redraws its emoji as characters.
 */
export const EmojiArtDecoration = Extension.create({
  name: "emojiArtDecoration",

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: emojiArtKey,
        state: {
          init: (_, state) => buildArt(state.doc),
          apply: (tr, art) => {
            if (tr.getMeta(emojiArtKey)) return buildArt(tr.doc)
            return tr.docChanged ? updateArt(tr, art) : art
          },
        },
        props: {
          decorations: (state) => emojiArtKey.getState(state),
        },
        view: (view) => {
          const redraw = () => {
            if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(emojiArtKey, true))
          }
          const unsubscribe = subscribeEmojiSheets(redraw)
          // The spacing is measured in the body font, which changes when a font arrives after the first draw or
          // another one is chosen in settings.
          document.fonts?.addEventListener("loadingdone", redraw)
          const fontSetting = new MutationObserver(redraw)
          fontSetting.observe(document.documentElement, { attributeFilter: ["data-font-family"] })
          return {
            destroy: () => {
              unsubscribe()
              document.fonts?.removeEventListener("loadingdone", redraw)
              fontSetting.disconnect()
            },
          }
        },
      }),
    ]
  },
})
