import { useState, type ReactNode } from "react"
import type { EmojiEntry } from "@threahq/types"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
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

interface WorkspaceEmojiProps {
  workspaceId: string
  shortcode: string
  fallback?: string
}

/**
 * Renders an emoji from a shortcode, resolving from the workspace emoji cache.
 * Falls back to the shortcode itself if not found.
 */
export function WorkspaceEmoji({ workspaceId, shortcode, fallback }: WorkspaceEmojiProps) {
  const { getEmoji } = useWorkspaceEmoji(workspaceId)
  const entry = getEmoji(shortcode)
  if (entry) return <EmojiGlyph entry={entry} />
  return <>{fallback ?? shortcode}</>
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
