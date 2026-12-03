import { useMemo } from "react"
import { serializeToMarkdown } from "@threahq/prosemirror"
import { DEFAULT_USER_PREFERENCES, type JSONContent } from "@threahq/types"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { useEmojiLookup } from "@/lib/markdown/emoji-context"
import { EMOJI_PATTERN } from "@/lib/markdown/mention-renderer"

type ToEmoji = (shortcode: string) => string | null

let graphemes: Intl.Segmenter | null | undefined
const PICTOGRAPHIC = /^\p{Extended_Pictographic}/u
const FLAG = /^\p{Regional_Indicator}{2}$/u
const KEYCAP = /^[0-9#*]️?⃣$/
const WHITESPACE = /^\s+$/

function countNativeEmoji(text: string): number | null {
  graphemes ??= "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null
  if (!graphemes) return null
  let count = 0
  for (const { segment } of graphemes.segment(text)) {
    if (WHITESPACE.test(segment)) continue
    if (!PICTOGRAPHIC.test(segment) && !FLAG.test(segment) && !KEYCAP.test(segment)) return null
    count++
  }
  return count
}

/** Emoji count when the markdown is only emoji and whitespace, else null. */
export function countEmojiOnly(markdown: string, toEmoji: ToEmoji): number | null {
  const text = markdown.trim()
  if (!text) return null

  let count = 0
  let lastIndex = 0
  for (const match of text.matchAll(new RegExp(EMOJI_PATTERN.source, EMOJI_PATTERN.flags))) {
    if (!toEmoji(match[1])) return null
    const between = countNativeEmoji(text.slice(lastIndex, match.index))
    if (between === null) return null
    count += between + 1
    lastIndex = match.index + match[0].length
  }
  const rest = countNativeEmoji(text.slice(lastIndex))
  return rest === null ? null : count + rest
}

export function useJumboEmoji(contentMarkdown: string): boolean {
  const preferences = usePreferencesOptional()?.preferences
  const enabled = preferences?.jumboEmojiEnabled ?? DEFAULT_USER_PREFERENCES.jumboEmojiEnabled
  const max = preferences?.jumboEmojiMax ?? DEFAULT_USER_PREFERENCES.jumboEmojiMax
  const toEmoji = useEmojiLookup()
  const count = useMemo(
    () => (enabled ? countEmojiOnly(contentMarkdown, toEmoji) : null),
    [enabled, contentMarkdown, toEmoji]
  )
  return count !== null && count <= max
}

/** Judges an editor draft by the markdown it sends as, so the composer and timeline agree. */
export function useJumboEmojiContent(doc: JSONContent | null): boolean {
  return useJumboEmoji(useMemo(() => (doc ? serializeToMarkdown(doc) : ""), [doc]))
}
