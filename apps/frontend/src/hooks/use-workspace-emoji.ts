import { useWorkspaceMetadata } from "@/stores/workspace-store"
import { getWorkspaceEmojiIndexes } from "@/stores/actor-lookup"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { DEFAULT_USER_PREFERENCES, type EmojiEntry } from "@threahq/types"

interface WorkspaceEmojiData {
  emojis: EmojiEntry[]
  emojiWeights: Record<string, number>
  toEmoji: (shortcode: string) => string | null
  getEmoji: (shortcode: string) => EmojiEntry | undefined
  toShortcode: (emoji: string) => string | null
  fromEmoticon: (emoticon: string) => string | null
}

const EMPTY_EMOJIS: EmojiEntry[] = []
const EMPTY_WEIGHTS: Record<string, number> = {}

export function useWorkspaceEmoji(workspaceId: string): WorkspaceEmojiData {
  const metadata = useWorkspaceMetadata(workspaceId)
  const emojis = (metadata?.emojis ?? EMPTY_EMOJIS) as EmojiEntry[]
  const emojiWeights = metadata?.emojiWeights ?? EMPTY_WEIGHTS
  return getWorkspaceEmojiIndexes(workspaceId, emojis, emojiWeights)
}

export function useEmoticonConversion(
  fromEmoticon: WorkspaceEmojiData["fromEmoticon"]
): (emoticon: string) => string | null {
  const enabled = usePreferencesOptional()?.preferences?.convertEmoticons ?? DEFAULT_USER_PREFERENCES.convertEmoticons
  return useStableCallback((emoticon: string) => (enabled ? fromEmoticon(emoticon) : null))
}
