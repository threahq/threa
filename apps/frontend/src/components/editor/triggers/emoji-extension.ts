import { InputRule } from "@tiptap/core"
import { ReactNodeViewRenderer } from "@tiptap/react"
import Suggestion from "@tiptap/suggestion"
import { PluginKey } from "@tiptap/pm/state"
import type { SuggestionProps, SuggestionKeyDownProps } from "@tiptap/suggestion"
import type { EmojiEntry } from "@threahq/types"
import { EmojiNode } from "@threahq/prosemirror/schema"
import { currentWordContainsBacktick, isInBacktickWord } from "../markdown-guards"
import { showOnTypingOnly, withKeyboardCorrectionTolerance } from "./keyboard-correction-match"
import { currentSuggestionRange } from "./suggestion-range"
import { withClassName } from "./with-class-name"
import { definedAttributes } from "./create-trigger-extension"
import { EmojiAtomView } from "./emoji-atom-view"

export const EmojiPluginKey = new PluginKey("emoji")

export interface EmojiExtensionOptions {
  suggestion: {
    items: (props: { query: string }) => EmojiEntry[] | Promise<EmojiEntry[]>
    render: () => {
      onStart: (props: SuggestionProps<EmojiEntry>) => void
      onUpdate: (props: SuggestionProps<EmojiEntry>) => void
      onExit: (props: SuggestionProps<EmojiEntry>) => void
      onKeyDown: (props: SuggestionKeyDownProps) => boolean
    }
  }
  /** Look up emoji by shortcode - used for input rule auto-convert */
  toEmoji: (shortcode: string) => string | null
  /** Full entry by shortcode — a custom emoji inserts as an atom, having no character */
  getEmoji: (shortcode: string) => EmojiEntry | undefined
}

type MarkJSON = { type: string; attrs: Record<string, unknown> }

function emojiContent(entry: EmojiEntry | undefined, emoji: string, marks: MarkJSON[]) {
  return entry?.type === "custom"
    ? { type: "emoji", attrs: { shortcode: entry.shortcode }, marks }
    : { type: "text", text: emoji, marks }
}

/**
 * TipTap extension for :emoji: shortcuts.
 *
 * Features:
 * - Suggestion popup when typing ":" followed by query
 * - Input rule to auto-convert :shortcode: to editable emoji text
 * - Renders legacy emoji atom nodes from older message JSON
 */
export const EmojiExtension = EmojiNode.extend<EmojiExtensionOptions>({
  addStorage() {
    return { popupVisible: false }
  },

  addOptions() {
    return {
      suggestion: {
        items: () => [],
        render: () => ({
          onStart: () => {},
          onUpdate: () => {},
          onExit: () => {},
          onKeyDown: () => false,
        }),
      },
      toEmoji: () => null,
      getEmoji: () => undefined,
    }
  },

  // Match trigger atoms' text-like inline layout; Firefox Android handles
  // adjacent contenteditable=false inline-block emoji spans poorly.
  renderHTML(props) {
    return withClassName(this.parent!(props), "inline")
  },

  addNodeView() {
    return ReactNodeViewRenderer(EmojiAtomView, {
      as: "span",
      className: "inline",
      attrs: ({ HTMLAttributes }) => ({ ...definedAttributes(HTMLAttributes), "data-type": "emoji" }),
    })
  },

  addInputRules() {
    const { toEmoji, getEmoji } = this.options

    // Auto-convert :shortcode: when the closing colon is typed: built-in emoji
    // become text so mobile browsers delete them natively; a custom emoji has
    // no character, so it becomes an atom.
    return [
      new InputRule({
        find: /:([a-z0-9_+-]+):$/,
        handler: ({ state, range, match, chain }) => {
          const shortcode = match[1]
          const emoji = toEmoji(shortcode)
          if (!emoji) return null

          // Suppress inside an unclosed inline-code word (see markdown-guards).
          if (isInBacktickWord(state, range.from)) return null

          // A custom emoji atom reads as `:name:` to the rule, so `word:` typed after it
          // borrows its closing colon and the range would swallow the atom.
          let spansAtom = false
          state.doc.nodesBetween(range.from, range.to, (node) => {
            if (node.isLeaf && !node.isText) spansAtom = true
          })
          if (spansAtom) return null

          // Preserve marks at the caret so the converted emoji keeps surrounding styling.
          const $from = state.doc.resolve(range.from)
          const { storedMarks } = state
          const currentMarks = storedMarks || $from.marks()
          const marks = currentMarks.map((mark: { type: { name: string }; attrs: Record<string, unknown> }) => ({
            type: mark.type.name,
            attrs: mark.attrs,
          }))

          chain()
            .deleteRange(range)
            .insertContent([emojiContent(getEmoji(shortcode), emoji, marks)])
            .run()
        },
      }),
    ]
  },

  addProseMirrorPlugins() {
    const editor = this.editor
    return [
      Suggestion({
        editor,
        pluginKey: EmojiPluginKey,
        char: ":",
        allowSpaces: false,
        startOfLine: false,
        findSuggestionMatch: withKeyboardCorrectionTolerance(EmojiPluginKey, editor),
        shouldShow: showOnTypingOnly(EmojiPluginKey, editor),
        allow: ({ state, range }) => {
          const $from = state.doc.resolve(range.from)

          for (let depth = $from.depth; depth >= 0; depth--) {
            const node = $from.node(depth)
            if (node.type.name === "codeBlock") {
              return false
            }
          }

          const marks = $from.marks()
          if (marks.some((mark) => mark.type.name === "code")) {
            return false
          }

          const storedMarks = state.storedMarks || $from.marks()
          if (storedMarks.some((mark) => mark.type.name === "code")) {
            return false
          }

          // Suppress inside an unclosed inline-code word (see markdown-guards).
          if (currentWordContainsBacktick($from)) {
            return false
          }

          return true
        },
        ...this.options.suggestion,
        command: ({ editor, range, props }) => {
          const item = props as EmojiEntry
          const liveRange = currentSuggestionRange(EmojiPluginKey, editor, range)

          // Preserve marks at the caret so the inserted emoji keeps surrounding styling.
          const { $from } = editor.state.selection
          const { storedMarks } = editor.state
          const currentMarks = storedMarks || $from.marks()
          const marks = currentMarks.map((mark: { type: { name: string }; attrs: Record<string, unknown> }) => ({
            type: mark.type.name,
            attrs: mark.attrs,
          }))

          editor
            .chain()
            .focus()
            .deleteRange(liveRange)
            .insertContent([emojiContent(item, item.emoji, marks), { type: "text", text: " ", marks }])
            .run()
        },
      }),
    ]
  },
})
