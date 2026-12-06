import { Extension } from "@tiptap/core"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state"
import { Mapping, StepMap } from "@tiptap/pm/transform"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import { getEmojiArtUrl } from "@threahq/types"
import { createImageProbes } from "@/lib/image-probes"
import { countEmojiOnly, emojiRuns, presentedEmoji } from "@/lib/jumbo-emoji"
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

// INV-9 exception: every editor draws an emoji from one probe per image, so it is asked for once and its load
// redraws every editor showing it.
const emojiArt = createImageProbes()

/** @internal Test-only reset of the shared probes. */
export function resetEmojiArtForTests(): void {
  emojiArt.clear()
}

/** The room a painted emoji takes, given before its image loads so the text beside it never moves when it does. */
export const EMOJI_SPACE_CLASS = "editor-emoji"
export const EMOJI_ART_CLASS = "editor-emoji-art"

interface ArtState {
  decorations: DecorationSet
  /** Images of emoji drawn as their character because the image has not loaded. */
  awaited: ReadonlySet<string>
}

export const emojiArtKey = new PluginKey<ArtState>("emojiArtDecoration")

function decorateTextblock(block: ProseMirrorNode, pos: number, workspaceId: string, awaited: Set<string>) {
  const decorations: Decoration[] = []
  if (block.type.spec.code) return decorations
  block.forEach((child, offset) => {
    if (!child.isText || child.marks.some((mark) => mark.type.spec.code)) return
    const text = child.text ?? ""
    for (const { from, to } of presentedEmoji(text)) {
      const src = getEmojiArtUrl(workspaceId, text.slice(from, to))
      const start = pos + 1 + offset
      if (!emojiArt.isLoaded(src)) {
        awaited.add(src)
        decorations.push(Decoration.inline(start + from, start + to, { class: EMOJI_SPACE_CLASS }))
        continue
      }
      decorations.push(
        Decoration.inline(start + from, start + to, {
          class: `${EMOJI_SPACE_CLASS} ${EMOJI_ART_CLASS}`,
          style: `--emoji-art: url("${src}")`,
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
function updateArt(tr: Transaction, art: ArtState, workspaceId: string): ArtState {
  const start = tr.doc.content.findDiffStart(tr.before.content)
  const diffEnd = start === null ? null : tr.doc.content.findDiffEnd(tr.before.content)
  if (start === null || !diffEnd) return { ...art, decorations: art.decorations.map(tr.mapping, tr.doc) }
  const overlap = Math.max(0, start - Math.min(diffEnd.a, diffEnd.b))
  const endNew = diffEnd.a + overlap
  const endOld = diffEnd.b + overlap
  const awaited = new Set(art.awaited)
  let decorations = art.decorations.map(new Mapping([new StepMap([start, endOld - start, endNew - start])]), tr.doc)
  for (const [block, pos] of textblocksBetween(tr.doc, start - 1, endNew + 1)) {
    decorations = decorations
      .remove(decorations.find(pos, pos + block.nodeSize))
      .add(tr.doc, decorateTextblock(block, pos, workspaceId, awaited))
  }
  return { decorations, awaited }
}

function buildArt(doc: ProseMirrorNode, workspaceId: string): ArtState {
  const awaited = new Set<string>()
  const decorations = textblocksBetween(doc, 0, doc.content.size).flatMap(([block, pos]) =>
    decorateTextblock(block, pos, workspaceId, awaited)
  )
  return { decorations: DecorationSet.create(doc, decorations), awaited }
}

/**
 * Paints each standard emoji as its Noto image, the one sent messages show, while the document keeps the character.
 * The image is the background of a class on the emoji's own text, so the caret, IME, copy and serialization never
 * meet an extra node. An emoji is painted only once its image has loaded: CSS cannot bring back a hidden character
 * when a background fails. Its room is there from the start, so it keeps its character in the same space.
 */
export const EmojiArtDecoration = Extension.create<{ workspaceId: string | null }>({
  name: "emojiArtDecoration",

  addOptions() {
    return { workspaceId: null }
  },

  addProseMirrorPlugins() {
    const { workspaceId } = this.options
    if (!workspaceId) return []
    let redrawFrame: number | null = null

    const redrawSoon = (view: EditorView) => {
      redrawFrame ??= requestAnimationFrame(() => {
        redrawFrame = null
        if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(emojiArtKey, true))
      })
    }

    const requestAwaited = (view: EditorView) => {
      emojiArtKey.getState(view.state)?.awaited.forEach(emojiArt.request)
    }

    return [
      new Plugin<ArtState>({
        key: emojiArtKey,
        state: {
          init: (_, state) => buildArt(state.doc, workspaceId),
          apply: (tr, art) => {
            if (tr.getMeta(emojiArtKey)) return buildArt(tr.doc, workspaceId)
            return tr.docChanged ? updateArt(tr, art, workspaceId) : art
          },
        },
        props: {
          decorations: (state) => emojiArtKey.getState(state)?.decorations,
        },
        view: (view) => {
          requestAwaited(view)
          const unsubscribe = emojiArt.subscribe(() => {
            const awaited = emojiArtKey.getState(view.state)?.awaited
            if (awaited && [...awaited].some(emojiArt.isLoaded)) redrawSoon(view)
          })
          return {
            update: requestAwaited,
            destroy: () => {
              unsubscribe()
              if (redrawFrame !== null) cancelAnimationFrame(redrawFrame)
            },
          }
        },
      }),
    ]
  },
})
