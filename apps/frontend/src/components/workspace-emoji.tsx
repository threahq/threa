import { Fragment, useState, type CSSProperties, type Key, type ReactNode } from "react"
import type { EmojiEntry } from "@threahq/types"
import { CircleDashed } from "@/components/icons"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { stripShortcodeColons } from "@/lib/emoji-picker"
import { emojiSheetClass, emojiTile, useEmojiSheetStatus } from "@/lib/emoji-sheets"
import { presentedEmoji } from "@/lib/jumbo-emoji"
import { emojiMark } from "@/lib/range-text"
import { EMOJI_PATTERN, EmojiProvider, useEmojiEntryLookup } from "@/lib/markdown/emoji-context"

const EMOJI_IMAGE_CLASS = "inline-block h-[1.2em] w-[1.2em] object-contain align-text-bottom"

interface EmojiGlyphProps {
  entry: EmojiEntry
}

function CustomEmojiImage({ shortcode, imageUrl }: { shortcode: string; imageUrl: string }) {
  const [failed, setFailed] = useState(false)
  const token = `:${shortcode}:`
  if (failed) return <>{token}</>
  return (
    <img
      {...emojiMark(token)}
      src={imageUrl}
      alt={token}
      title={token}
      draggable={false}
      onError={() => setFailed(true)}
      className={EMOJI_IMAGE_CLASS}
    />
  )
}

function StandardEmojiImage({ glyph }: { glyph: string }) {
  const tile = useEmojiSheetStatus() === "failed" ? null : emojiTile(glyph)
  if (!tile) return <>{glyph}</>
  return (
    <span
      role="img"
      aria-label={glyph}
      {...emojiMark(glyph)}
      className={`emoji-sprite ${emojiSheetClass(tile)}`}
      style={{ "--emoji-column": tile.column, "--emoji-row": tile.row } as CSSProperties}
    />
  )
}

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

export function EmojiGlyph({ entry }: EmojiGlyphProps) {
  if (entry.type !== "custom") return <StandardEmojiImage key={entry.emoji} glyph={entry.emoji} />
  if (!entry.imageUrl) return <EmojiPlaceholder shortcode={entry.shortcode} />
  return <CustomEmojiImage key={entry.imageUrl} shortcode={entry.shortcode} imageUrl={entry.imageUrl} />
}

function deletedEmojiEntry(name: string): EmojiEntry {
  return { type: "custom", shortcode: name, emoji: `:${name}:`, group: "custom", order: 0, aliases: [name] }
}

export function answersTo(entry: EmojiEntry, shortcodes: ReadonlySet<string>): boolean {
  return shortcodes.has(entry.shortcode) || entry.aliases.some((a) => shortcodes.has(a))
}

export function deletedEmojiEntries(emojis: EmojiEntry[], shortcodes: ReadonlySet<string>): EmojiEntry[] {
  if (shortcodes.size === 0) return []
  const known = new Set(emojis.flatMap((e) => [e.shortcode, ...e.aliases]))
  return [...shortcodes].filter((s) => !known.has(s)).map(deletedEmojiEntry)
}

const SHORTCODE_TOKEN = /^:?[a-z0-9_+-]+:?$/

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
  emoji: string
}

export function WorkspaceEmoji({ workspaceId, emoji }: WorkspaceEmojiProps) {
  return slotEmoji(emoji, useWorkspaceEmoji(workspaceId).getEmoji(emoji))
}

export function SlotEmoji({ emoji }: { emoji: string }) {
  return slotEmoji(emoji, useEmojiEntryLookup()(emoji))
}

export function AvatarFallbackText({ children }: { children: string }) {
  if (children.startsWith(":")) return <SlotEmoji emoji={children} />
  return <EmojiText>{children}</EmojiText>
}

function slotEmoji(emoji: string, entry: EmojiEntry | undefined): ReactNode {
  if (entry) return <EmojiGlyph entry={entry} />
  if (SHORTCODE_TOKEN.test(emoji)) return <EmojiPlaceholder shortcode={emoji} />
  return withEmojiImages(emoji)
}

interface EmojiTextProps {
  children: string
}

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

export function WorkspaceEmojiProvider({ workspaceId, children }: WorkspaceEmojiProviderProps) {
  const { emojis } = useWorkspaceEmoji(workspaceId)
  return <EmojiProvider emojis={emojis}>{children}</EmojiProvider>
}
