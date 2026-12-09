import { Extension, type ChainedCommands, type Editor } from "@tiptap/core"
import Suggestion from "@tiptap/suggestion"
import type { PluginKey } from "@tiptap/pm/state"
import type { ResolvedPos } from "@tiptap/pm/model"
import type { SuggestionProps, SuggestionKeyDownProps } from "@tiptap/suggestion"
import { getParentTextBefore } from "../markdown-guards"
import { showOnTypingOnly } from "./keyboard-correction-match"

export interface InlineSearchOptions<T> {
  suggestion: {
    items: (props: { query: string }) => T[] | Promise<T[]>
    render: () => {
      onStart: (props: SuggestionProps<T>) => void
      onUpdate: (props: SuggestionProps<T>) => void
      onExit: (props: SuggestionProps<T>) => void
      onKeyDown: (props: SuggestionKeyDownProps) => boolean
    }
  }
  takeOver?: (pick: { editor: Editor; item: T }) => boolean
}

interface InlineSearchConfig<T> {
  name: string
  trigger: string
  pluginKey: PluginKey
  insert: (chain: ChainedCommands, item: T) => ChainedCommands
}

export function createInlineSearchExtension<T>({ name, trigger, pluginKey, insert }: InlineSearchConfig<T>) {
  const pattern = new RegExp(`(?:^|\\s)${trigger}[ \\t](.*)$`)

  const findMatch = ({ $position }: { $position: ResolvedPos }) => {
    const match = getParentTextBefore($position).match(pattern)
    if (!match) return null

    const fullMatch = match[0]
    const text = fullMatch.trimStart()
    const leading = fullMatch.length - text.length
    return {
      range: { from: $position.pos - fullMatch.length + leading, to: $position.pos },
      query: match[1] ?? "",
      text,
    }
  }

  return Extension.create<InlineSearchOptions<T>>({
    name,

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
      }
    },

    addProseMirrorPlugins() {
      const { takeOver } = this.options
      return [
        Suggestion<T>({
          editor: this.editor,
          pluginKey,
          char: trigger,
          allowSpaces: true,
          startOfLine: false,
          findSuggestionMatch: findMatch,
          shouldShow: showOnTypingOnly(pluginKey, this.editor),
          allow: ({ state, range }) => {
            const $from = state.doc.resolve(range.from)
            for (let depth = $from.depth; depth >= 0; depth--) {
              if ($from.node(depth).type.name === "codeBlock") return false
            }
            const marks = state.storedMarks ?? $from.marks()
            return !marks.some((mark) => mark.type.name === "code")
          },
          ...this.options.suggestion,
          command: ({ editor, range, props }) => {
            if (takeOver?.({ editor, item: props as T })) return
            insert(editor.chain().focus().deleteRange(range), props as T).run()
          },
        }),
      ]
    },
  })
}
