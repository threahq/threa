import type { ReactNode } from "react"
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react"
import { EmojiGlyph } from "@/components/workspace-emoji"
import { useEmojiEntryLookup } from "@/lib/markdown/emoji-context"

/**
 * In-composer emoji atom (TipTap NodeView). A custom emoji draws its live image from the
 * workspace emoji context; a legacy atom draws its stored character; an unknown or
 * deleted emoji reads as its `:name:` token.
 */
export function EmojiAtomView({ node }: ReactNodeViewProps) {
  const { shortcode, emoji } = node.attrs as { shortcode: string | null; emoji: string | null }
  const entry = useEmojiEntryLookup()(shortcode ?? "")
  let glyph: ReactNode = emoji ?? `:${shortcode ?? ""}:`
  if (entry?.type === "custom") glyph = <EmojiGlyph entry={entry} />
  else if (!emoji && entry) glyph = entry.emoji
  return <NodeViewWrapper as="span">{glyph}</NodeViewWrapper>
}
