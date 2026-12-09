import type { EmojiPack } from "@threahq/types"
import emojiData from "./emoji-data.json"

const SHORTCODE_REGEX = /^:[a-z0-9_+-]+:$/

const emojiToShortcode = new Map<string, string>()
const shortcodeToEmoji = new Map<string, string>()

for (const { emoji, shortcodes } of emojiData.emojis) {
  const primaryShortcode = shortcodes[0]

  for (const shortcode of shortcodes) {
    shortcodeToEmoji.set(shortcode, emoji)
  }

  if (!emojiToShortcode.has(emoji)) {
    emojiToShortcode.set(emoji, primaryShortcode)
  }

  const withoutVariation = emoji.replace(/\uFE0F/g, "")
  if (withoutVariation !== emoji && !emojiToShortcode.has(withoutVariation)) {
    emojiToShortcode.set(withoutVariation, primaryShortcode)
  }
}

export function toShortcode(input: string): string | null {
  const trimmed = input.trim()

  if (SHORTCODE_REGEX.test(trimmed)) {
    const name = trimmed.slice(1, -1)
    if (shortcodeToEmoji.has(name)) {
      return trimmed
    }
    return null
  }

  const name = emojiToShortcode.get(trimmed)
  if (name) {
    return `:${name}:`
  }

  const withoutVariationSelector = trimmed.replace(/\uFE0F/g, "")
  const nameWithout = emojiToShortcode.get(withoutVariationSelector)
  if (nameWithout) {
    return `:${nameWithout}:`
  }

  return null
}

export function toEmoji(shortcode: string): string | null {
  const trimmed = shortcode.trim()

  const name = trimmed.startsWith(":") && trimmed.endsWith(":") ? trimmed.slice(1, -1) : trimmed

  return shortcodeToEmoji.get(name) ?? null
}

export function isValidShortcode(shortcode: string): boolean {
  const trimmed = shortcode.trim()
  const name = trimmed.startsWith(":") && trimmed.endsWith(":") ? trimmed.slice(1, -1) : trimmed
  return shortcodeToEmoji.has(name)
}

const EMOJI_REGEX =
  /\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}|(\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Emoji_Modifier_Base})(\p{Emoji_Modifier}|[\uFE0E\uFE0F]|\u200D(\p{Extended_Pictographic}|\p{Emoji_Presentation}))*/gu

export function normalizeMessage(message: string): string {
  return message.replace(EMOJI_REGEX, (match) => {
    const shortcode = emojiToShortcode.get(match)
    if (shortcode) {
      return `:${shortcode}:`
    }
    const withoutVariation = match.replace(/\uFE0F/g, "")
    const shortcodeWithout = emojiToShortcode.get(withoutVariation)
    if (shortcodeWithout) {
      return `:${shortcodeWithout}:`
    }
    return match
  })
}

export interface EmojiEntry {
  shortcode: string
  emoji: string
  type: "native" | "custom"
  group: string
  order: number
  aliases: string[]
  keywords: string[]
  emoticons?: string[]
  id?: string
  imageUrl?: string
  createdBy?: string
  createdAt?: string
  pack?: EmojiPack
}

const emojiList: EmojiEntry[] = emojiData.emojis.map(({ emoji, shortcodes, group, order, keywords, emoticons }) => ({
  shortcode: shortcodes[0],
  emoji,
  type: "native" as const,
  group: group ?? "symbols",
  order: order ?? 9999,
  aliases: shortcodes,
  keywords: keywords ?? [],
  ...(emoticons ? { emoticons } : {}),
}))

export function getEmojiList(): EmojiEntry[] {
  return emojiList
}
