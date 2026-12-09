import { escapeForRegEx, type Editor } from "@tiptap/core"
import type { PluginKey, Transaction } from "@tiptap/pm/state"
import { findSuggestionMatch, type SuggestionMatch, type Trigger } from "@tiptap/suggestion"

export function withKeyboardCorrectionTolerance(pluginKey: PluginKey, editor: Editor): typeof findSuggestionMatch {
  const wasActive = previousActive(pluginKey, editor)

  return (config: Trigger): SuggestionMatch => {
    const match = findSuggestionMatch(config)
    if (match) return match
    if (!wasActive()) return null

    const { char, allowSpaces, allowToIncludeChar, allowedPrefixes, startOfLine, $position } = config
    if (allowSpaces || allowToIncludeChar) return null

    const text = $position.nodeBefore?.isText && $position.nodeBefore.text
    if (!text) return null

    const escapedChar = escapeForRegEx(char)
    const prefix = startOfLine ? "^" : ""
    const corrected = text.match(new RegExp(`${prefix}${escapedChar} [^\\s${escapedChar}]+ ?$`))
    if (!corrected || corrected.index === undefined) return null

    const matchPrefix = text.slice(Math.max(0, corrected.index - 1), corrected.index)
    if (allowedPrefixes !== null && !new RegExp(`^[${allowedPrefixes.join("")}\0]?$`).test(matchPrefix)) {
      return null
    }

    const from = $position.pos - text.length + corrected.index
    return {
      range: { from, to: $position.pos },
      query: corrected[0].slice(char.length + 1).trimEnd(),
      text: corrected[0],
    }
  }
}

function previousActive(pluginKey: PluginKey, editor: Editor) {
  return () => (pluginKey.getState(editor.state) as { active?: boolean } | undefined)?.active === true
}

export function showOnTypingOnly(pluginKey: PluginKey, editor: Editor) {
  const wasActive = previousActive(pluginKey, editor)
  return ({ transaction }: { transaction: Transaction }) => transaction.docChanged || wasActive()
}
