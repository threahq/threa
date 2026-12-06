import { useMemo } from "react"
import { DEFAULT_USER_PREFERENCES } from "@threahq/types"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { EMOJI_PATTERN, useEmojiLookup } from "@/lib/markdown/emoji-context"

type ToEmoji = (shortcode: string) => string | null

let graphemes: Intl.Segmenter | null | undefined
const PICTOGRAPHIC = /^\p{Extended_Pictographic}/u
const FLAG = /^\p{Regional_Indicator}{2}$/u
const KEYCAP = /^[0-9#*]️?⃣$/
const WHITESPACE = /^\s+$/

function segmentGraphemes(text: string): Intl.Segments | null {
  graphemes ??= "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null
  return graphemes?.segment(text) ?? null
}

function isEmojiGrapheme(segment: string): boolean {
  return PICTOGRAPHIC.test(segment) || FLAG.test(segment) || KEYCAP.test(segment)
}

function countNativeEmoji(text: string): number | null {
  const segments = segmentGraphemes(text)
  if (!segments) return null
  let count = 0
  for (const { segment } of segments) {
    if (WHITESPACE.test(segment)) continue
    if (!isEmojiGrapheme(segment)) return null
    count++
  }
  return count
}

/** Offsets of each run of adjacent emoji in the text. */
export function emojiRuns(text: string): Array<{ from: number; to: number }> {
  const runs: Array<{ from: number; to: number }> = []
  for (const { segment, index } of segmentGraphemes(text) ?? []) {
    if (!isEmojiGrapheme(segment)) continue
    const last = runs.at(-1)
    if (last?.to === index) last.to = index + segment.length
    else runs.push({ from: index, to: index + segment.length })
  }
  return runs
}

const EMOJI_PRESENTATION = /\p{Emoji_Presentation}|\u{FE0F}|^\p{Cn}/u

/**
 * Offsets of each emoji grapheme that shows as an emoji rather than text: a bare `©` or digit
 * stays text, while the same character with U+FE0F, or anything with emoji presentation, is an emoji.
 * A pictograph the JS engine does not know yet (`\p{Cn}`) is newer than its Unicode tables, so it is an emoji too.
 * U+FE0E asks for the text form of any of them, so it stays text.
 */
export function presentedEmoji(text: string): Array<{ from: number; to: number }> {
  const found: Array<{ from: number; to: number }> = []
  for (const { segment, index } of segmentGraphemes(text) ?? []) {
    if (isEmojiGrapheme(segment) && EMOJI_PRESENTATION.test(segment) && !segment.includes("\u{FE0E}")) {
      found.push({ from: index, to: index + segment.length })
    }
  }
  return found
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

/** The most emoji a message may hold and still show large, or null when the user turned large emoji off. */
export function useJumboEmojiMax(): number | null {
  const preferences = usePreferencesOptional()?.preferences
  const enabled = preferences?.jumboEmojiEnabled ?? DEFAULT_USER_PREFERENCES.jumboEmojiEnabled
  return enabled ? (preferences?.jumboEmojiMax ?? DEFAULT_USER_PREFERENCES.jumboEmojiMax) : null
}

export function useJumboEmoji(contentMarkdown: string): boolean {
  const max = useJumboEmojiMax()
  const toEmoji = useEmojiLookup()
  const count = useMemo(
    () => (max === null ? null : countEmojiOnly(contentMarkdown, toEmoji)),
    [max, contentMarkdown, toEmoji]
  )
  return count !== null && max !== null && count <= max
}
