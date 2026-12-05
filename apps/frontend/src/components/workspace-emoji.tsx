import { useState, type ReactNode } from "react"
import type { EmojiEntry } from "@threahq/types"
import { CircleDashed } from "lucide-react"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { stripShortcodeColons } from "@/lib/emoji-picker"
import { EMOJI_PATTERN, EmojiProvider, useEmojiEntryLookup } from "@/lib/markdown/emoji-context"

interface EmojiGlyphProps {
  entry: EmojiEntry
}

/** A custom emoji's image, sized in em to sit on the text line; its `:name:` when the image cannot load. */
function CustomEmojiImage({ shortcode, imageUrl }: { shortcode: string; imageUrl: string }) {
  const [failed, setFailed] = useState(false)
  const token = `:${shortcode}:`
  if (failed) return <>{token}</>
  return (
    <img
      src={imageUrl}
      alt={token}
      title={token}
      draggable={false}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="inline-block h-[1.2em] w-[1.2em] object-contain align-text-bottom"
    />
  )
}

/** One emoji: a custom emoji's image or the unicode character. */
export function EmojiGlyph({ entry }: EmojiGlyphProps) {
  if (entry.type === "custom" && entry.imageUrl) {
    return <CustomEmojiImage key={entry.imageUrl} shortcode={entry.shortcode} imageUrl={entry.imageUrl} />
  }
  return <>{entry.emoji}</>
}

const SHORTCODE_TOKEN = /^:?[a-z0-9_+-]+:?$/

/** Greyed stand-in for a shortcode that no longer resolves, the footprint of a custom emoji image. */
function EmojiPlaceholder({ shortcode }: { shortcode: string }) {
  const token = `:${stripShortcodeColons(shortcode)}:`
  return (
    <span
      role="img"
      aria-label={token}
      title={token}
      className="inline-flex h-[1.2em] w-[1.2em] items-center justify-center align-text-bottom text-muted-foreground/60"
    >
      <CircleDashed aria-hidden className="h-full w-full" />
    </span>
  )
}

interface WorkspaceEmojiProps {
  workspaceId: string
  /** A stored emoji: a shortcode, with or without colons, or a unicode glyph. */
  emoji: string
}

/**
 * One emoji in a slot sized for a glyph. A shortcode that no longer resolves,
 * such as a deleted custom emoji, draws a placeholder named by its `:name:`.
 * Running text keeps the `:name:` instead (`EmojiText`).
 */
export function WorkspaceEmoji({ workspaceId, emoji }: WorkspaceEmojiProps) {
  const entry = useWorkspaceEmoji(workspaceId).getEmoji(emoji)
  if (entry) return <EmojiGlyph entry={entry} />
  if (SHORTCODE_TOKEN.test(emoji)) return <EmojiPlaceholder shortcode={emoji} />
  return <>{emoji}</>
}

interface EmojiTextProps {
  children: string
}

/**
 * Free text with its `:name:` tokens that resolve to a custom emoji drawn as images.
 * Everything else, including bare words and built-in shortcodes, stays text as given.
 */
export function EmojiText({ children }: EmojiTextProps) {
  const getEmoji = useEmojiEntryLookup()
  const parts: ReactNode[] = []
  let lastIndex = 0
  for (const match of children.matchAll(new RegExp(EMOJI_PATTERN.source, EMOJI_PATTERN.flags))) {
    const entry = getEmoji(match[1])
    if (entry?.type !== "custom") continue
    if (match.index > lastIndex) parts.push(children.slice(lastIndex, match.index))
    parts.push(<EmojiGlyph key={match.index} entry={entry} />)
    lastIndex = match.index + match[0].length
  }
  if (parts.length === 0) return children
  if (lastIndex < children.length) parts.push(children.slice(lastIndex))
  return <>{parts}</>
}

interface WorkspaceEmojiProviderProps {
  workspaceId: string
  children: ReactNode
}

/**
 * Provides emoji lookup context to children using workspace emoji data.
 * Wrap message lists and other content that displays :shortcode: emojis.
 */
export function WorkspaceEmojiProvider({ workspaceId, children }: WorkspaceEmojiProviderProps) {
  const { emojis } = useWorkspaceEmoji(workspaceId)
  return <EmojiProvider emojis={emojis}>{children}</EmojiProvider>
}
