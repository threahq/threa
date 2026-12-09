import { Extension } from "@tiptap/core"
import Suggestion from "@tiptap/suggestion"
import { PluginKey } from "@tiptap/pm/state"
import type { SuggestionProps, SuggestionKeyDownProps } from "@tiptap/suggestion"
import { formatISODate, getPastDatePresets, getFutureDatePresets } from "@/lib/dates"
import { getParentTextBefore } from "../markdown-guards"

export const DateFilterPluginKey = new PluginKey("dateFilter")

export type DateFilterType = "after" | "before"

export interface DateFilterItem {
  id: string
  label: string
  value: string
  description: string
  filterType: DateFilterType
  isCustom?: boolean
}

export function getDateFilterOptions(filterType: DateFilterType): DateFilterItem[] {
  const now = new Date()
  const presets = filterType === "after" ? getPastDatePresets(now) : getFutureDatePresets(now)

  const items: DateFilterItem[] = presets.map((preset) => ({
    id: preset.id,
    label: preset.label,
    value: formatISODate(preset.date),
    description: formatISODate(preset.date),
    filterType,
  }))

  items.push({
    id: "custom",
    label: "Pick a date...",
    value: "",
    description: "Open calendar",
    filterType,
    isCustom: true,
  })

  return items
}

export interface DateFilterOptions {
  suggestion: {
    items: (props: { query: string }) => DateFilterItem[] | Promise<DateFilterItem[]>
    render: () => {
      onStart: (props: SuggestionProps<DateFilterItem>) => void
      onUpdate: (props: SuggestionProps<DateFilterItem>) => void
      onExit: () => void
      onKeyDown: (props: SuggestionKeyDownProps) => boolean
    }
  }
}

function findDateFilterMatch(config: {
  char: string
  allowSpaces: boolean
  allowedPrefixes: string[] | null
  startOfLine: boolean
  $position: import("@tiptap/pm/model").ResolvedPos
}) {
  const { $position } = config

  const textBefore = getParentTextBefore($position)

  const match = textBefore.match(/(?:^|\s|\?)(after:|before:)(.*)$/)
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

export const DateFilterExtension = Extension.create<DateFilterOptions>({
  name: "dateFilter",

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
        pluginKey: DateFilterPluginKey,
        char: "after:",
        allowSpaces: false,
        findSuggestionMatch: findDateFilterMatch,
        ...this.options.suggestion,
        command: ({ editor, range, props }) => {
          const item = props as DateFilterItem
          editor.chain().focus().deleteRange(range).insertContent(`${item.filterType}:${item.value} `).run()
        },
      }),
    ]
  },
})
