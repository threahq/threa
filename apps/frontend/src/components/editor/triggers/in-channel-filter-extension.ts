import { Extension } from "@tiptap/core"
import Suggestion from "@tiptap/suggestion"
import { PluginKey } from "@tiptap/pm/state"
import type { SuggestionProps, SuggestionKeyDownProps } from "@tiptap/suggestion"
import type { ChannelItem } from "./types"
import { getParentTextBefore } from "../markdown-guards"

export const InChannelFilterPluginKey = new PluginKey("inChannelFilter")

export interface InChannelFilterOptions {
  suggestion: {
    items: (props: { query: string }) => ChannelItem[] | Promise<ChannelItem[]>
    render: () => {
      onStart: (props: SuggestionProps<ChannelItem>) => void
      onUpdate: (props: SuggestionProps<ChannelItem>) => void
      onExit: (props: SuggestionProps<ChannelItem>) => void
      onKeyDown: (props: SuggestionKeyDownProps) => boolean
    }
  }
}

function findInChannelFilterMatch(config: {
  char: string
  allowSpaces: boolean
  allowedPrefixes: string[] | null
  startOfLine: boolean
  $position: import("@tiptap/pm/model").ResolvedPos
}) {
  const { $position } = config

  const textBefore = getParentTextBefore($position)

  const match = textBefore.match(/(?:^|\s|\?)(in:#?)(?!@)(\S*)$/)
  if (!match) return null

  const fullMatch = match[0]
  const triggerPart = match[1]
  const query = match[2] || ""

  const matchStart = $position.pos - fullMatch.length + (fullMatch.startsWith(" ") ? 1 : 0)

  return {
    range: { from: matchStart, to: $position.pos },
    query,
    text: triggerPart + query,
  }
}

export const InChannelFilterExtension = Extension.create<InChannelFilterOptions>({
  name: "inChannelFilter",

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
    return [
      Suggestion({
        editor: this.editor,
        pluginKey: InChannelFilterPluginKey,
        char: "in:",
        allowSpaces: false,
        findSuggestionMatch: findInChannelFilterMatch,
        ...this.options.suggestion,
        command: ({ editor, range, props }) => {
          const item = props as ChannelItem
          editor.chain().focus().deleteRange(range).insertContent(`in:#${item.slug} `).run()
        },
      }),
    ]
  },
})
