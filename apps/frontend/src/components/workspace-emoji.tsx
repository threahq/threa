import { Fragment, useLayoutEffect, useRef, useState, type Key, type ReactNode } from "react"
import { getEmojiArtUrl, type EmojiEntry } from "@threahq/types"
import { CircleDashed } from "lucide-react"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { stripShortcodeColons } from "@/lib/emoji-picker"
import { presentedEmoji } from "@/lib/jumbo-emoji"
import { emojiImageMark } from "@/lib/range-text"
import { EMOJI_PATTERN, EmojiProvider, useEmojiEntryLookup, useEmojiWorkspaceId } from "@/lib/markdown/emoji-context"

const EMOJI_IMAGE_CLASS = "inline-block h-[1.2em] w-[1.2em] object-contain align-text-bottom"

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
      className={EMOJI_IMAGE_CLASS}
    />
  )
}

/**
 * A standard emoji's Noto image in the same box as a custom emoji. While the image is on its way, `.emoji-art`
 * draws the device's own character in that box, so a slow image is never a gap in a sentence. The bare character
 * when no workspace serves the image or the image cannot load.
 */
function StandardEmojiImage({ glyph }: { glyph: string }) {
  const workspaceId = useEmojiWorkspaceId()
  const image = useRef<HTMLImageElement>(null)
  const [status, setStatus] = useState<"pending" | "loaded" | "failed">("pending")
  // An image the page already holds is complete before its load event, so it shows in the first frame.
  useLayoutEffect(() => {
    if (image.current?.complete && image.current.naturalWidth > 0) setStatus("loaded")
  }, [])
  if (!workspaceId || status === "failed") return <>{glyph}</>
  return (
    <span className="emoji-art" data-pending={status === "pending" ? glyph : undefined}>
      <img
        {...emojiImageMark}
        ref={image}
        src={getEmojiArtUrl(workspaceId, glyph)}
        alt={glyph}
        draggable={false}
        loading="lazy"
        decoding="async"
        onLoad={() => setStatus("loaded")}
        onError={() => setStatus("failed")}
        className="block h-full w-full object-contain"
      />
    </span>
  )
}

/** The text with each emoji-presented grapheme drawn as its image; the string itself when it has none. */
export function withEmojiImages(text: string, key?: Key): ReactNode {
  const parts: ReactNode[] = []
  let lastIndex = 0
  for (const { from, to } of presentedEmoji(text)) {
    if (from > lastIndex) parts.push(text.slice(lastIndex, from))
    const glyph = text.slice(from, to)
    parts.push(<StandardEmojiImage key={`${from}-${glyph}`} glyph={glyph} />)
    lastIndex = to
  }
  if (parts.length === 0) return text
  if (lastIndex < text.length) parts.push(text.slice(lastIndex))
  return <Fragment key={key}>{parts}</Fragment>
}

/** One emoji: a custom emoji's image or the standard emoji's image. */
export function EmojiGlyph({ entry }: EmojiGlyphProps) {
  if (entry.type !== "custom") return <StandardEmojiImage key={entry.emoji} glyph={entry.emoji} />
  if (!entry.imageUrl) return <>{entry.emoji}</>
  return <CustomEmojiImage key={entry.imageUrl} shortcode={entry.shortcode} imageUrl={entry.imageUrl} />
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
  return withEmojiImages(emoji)
}

interface EmojiTextProps {
  children: string
}

/**
 * Free text with its `:name:` tokens that resolve to a custom emoji and its unicode emoji
 * drawn as images. Everything else, including bare words and built-in shortcodes, stays text as given.
 */
export function EmojiText({ children }: EmojiTextProps) {
  const getEmoji = useEmojiEntryLookup()
  const parts: ReactNode[] = []
  let lastIndex = 0
  for (const match of children.matchAll(new RegExp(EMOJI_PATTERN.source, EMOJI_PATTERN.flags))) {
    const entry = getEmoji(match[1])
    if (entry?.type !== "custom") continue
    if (match.index > lastIndex)
      parts.push(withEmojiImages(children.slice(lastIndex, match.index), `text-${lastIndex}`))
    parts.push(<EmojiGlyph key={match.index} entry={entry} />)
    lastIndex = match.index + match[0].length
  }
  if (parts.length === 0) return withEmojiImages(children)
  if (lastIndex < children.length) parts.push(withEmojiImages(children.slice(lastIndex), `text-${lastIndex}`))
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
  return (
    <EmojiProvider emojis={emojis} workspaceId={workspaceId}>
      {children}
    </EmojiProvider>
  )
}
