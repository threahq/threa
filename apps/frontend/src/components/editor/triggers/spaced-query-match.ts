import { escapeForRegEx } from "@tiptap/core"
import { findSuggestionMatch, type SuggestionMatch, type Trigger } from "@tiptap/suggestion"

export function withSpacedQuery(
  base: typeof findSuggestionMatch,
  hasMatches: (query: string) => boolean
): typeof findSuggestionMatch {
  return (config: Trigger): SuggestionMatch => spacedMatch(config, hasMatches) ?? base(config)
}

function triggerStart(text: string, char: string): number | null {
  const last = text.lastIndexOf(char)
  if (last < 0) return null
  let start = last
  while (start >= char.length && text.startsWith(char, start - char.length)) start -= char.length
  return start
}

function spacedMatch(config: Trigger, hasMatches: (query: string) => boolean): SuggestionMatch {
  const { char, allowedPrefixes, startOfLine, $position } = config
  const text = $position.nodeBefore?.isText && $position.nodeBefore.text
  if (!text) return null

  const start = triggerStart(text, char)
  if (start === null) return null
  if (startOfLine && start !== 0) return null

  const prefix = text.slice(Math.max(0, start - 1), start)
  if (allowedPrefixes !== null && !new RegExp(`^[${allowedPrefixes.join("")}\0]?$`).test(prefix)) return null

  const query = text.slice(start + char.length)
  if (!query.includes(" ")) return null

  const term = query.replace(new RegExp(`^(?:${escapeForRegEx(char)})*`), "")
  if (term.startsWith(" ")) return null

  const words = query.split(" ")
  for (let count = 1; count < words.length; count++) {
    if (!hasMatches(words.slice(0, count).join(" "))) return null
  }

  return {
    range: { from: $position.pos - text.length + start, to: $position.pos },
    query,
    text: text.slice(start),
  }
}
