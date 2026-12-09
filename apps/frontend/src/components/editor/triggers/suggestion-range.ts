import type { Editor } from "@tiptap/react"
import type { PluginKey } from "@tiptap/pm/state"

export interface SuggestionRange {
  from: number
  to: number
}

export function currentSuggestionRange(
  pluginKey: PluginKey,
  editor: Editor,
  snapshot: SuggestionRange
): SuggestionRange {
  const state = pluginKey.getState(editor.state) as { active?: boolean; range?: SuggestionRange } | undefined
  return state?.active === true && state.range ? state.range : snapshot
}
