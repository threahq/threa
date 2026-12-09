import type { StreamType } from "@threahq/types"
import { Extension } from "@tiptap/core"
import Suggestion from "@tiptap/suggestion"
import { PluginKey } from "@tiptap/pm/state"
import type { SuggestionProps, SuggestionKeyDownProps } from "@tiptap/suggestion"
import { getParentTextBefore } from "../markdown-guards"

export const FilterTypePluginKey = new PluginKey("filterType")

export interface FilterTypeItem {
  id: string
  value: StreamType
  label: string
  description: string
}

export const FILTER_TYPE_OPTIONS: FilterTypeItem[] = [
  { id: "scratchpad", value: "scratchpad", label: "Scratchpad", description: "Personal notes and AI companion" },
  { id: "channel", value: "channel", label: "Channel", description: "Public or private team channels" },
  { id: "dm", value: "dm", label: "Direct Message", description: "One-on-one conversations" },
  { id: "thread", value: "thread", label: "Thread", description: "Nested discussions" },
]

export const STREAM_FILTER_TYPE_OPTIONS: FilterTypeItem[] = [
  ...FILTER_TYPE_OPTIONS,
  { id: "doc", value: "doc", label: "Doc", description: "Collaborative documents" },
]

export interface FilterTypeOptions {
  suggestion: {
    items: (props: { query: string }) => FilterTypeItem[] | Promise<FilterTypeItem[]>
    render: () => {
      onStart: (props: SuggestionProps<FilterTypeItem>) => void
      onUpdate: (props: SuggestionProps<FilterTypeItem>) => void
      onExit: (props: SuggestionProps<FilterTypeItem>) => void
      onKeyDown: (props: SuggestionKeyDownProps) => boolean
    }
  }
}

function findFilterTypeMatch(config: {
  char: string
  allowSpaces: boolean
  allowedPrefixes: string[] | null
  startOfLine: boolean
  $position: import("@tiptap/pm/model").ResolvedPos
}) {
  const { $position } = config

  const textBefore = getParentTextBefore($position)

  const match = textBefore.match(/(?:^|\s|\?)(is:)(\S*)$/)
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

export const FilterTypeExtension = Extension.create<FilterTypeOptions>({
  name: "filterType",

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
        pluginKey: FilterTypePluginKey,
        char: "is:",
        allowSpaces: false,
        findSuggestionMatch: findFilterTypeMatch,
        ...this.options.suggestion,
        command: ({ editor, range, props }) => {
          const item = props as FilterTypeItem
          editor.chain().focus().deleteRange(range).insertContent(`is:${item.value} `).run()
        },
      }),
    ]
  },
})
