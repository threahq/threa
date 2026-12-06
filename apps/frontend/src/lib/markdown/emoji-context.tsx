import { createContext, useContext, useMemo, type ReactNode } from "react"
import type { EmojiEntry } from "@threahq/types"
import { buildShortcodeIndex, stripShortcodeColons } from "@/lib/emoji-picker"

export const EMOJI_PATTERN = /:([a-z0-9_+-]+):/g

type ToEmoji = (shortcode: string) => string | null
type GetEmoji = (shortcode: string) => EmojiEntry | undefined

interface EmojiContextValue {
  toEmoji: ToEmoji
  getEmoji: GetEmoji
  workspaceId: string | null
}

const EmojiContext = createContext<EmojiContextValue | null>(null)

interface EmojiProviderProps {
  emojis: EmojiEntry[]
  /** The workspace that serves standard emoji images; without one they draw as text. */
  workspaceId?: string
  children: ReactNode
}

/**
 * Provider that supplies emoji lookup for rendering.
 * Wraps markdown content to enable :shortcode: → emoji conversion.
 */
export function EmojiProvider({ emojis, workspaceId, children }: EmojiProviderProps) {
  const value = useMemo<EmojiContextValue>(() => {
    const index = buildShortcodeIndex(emojis)
    const getEmoji = (shortcode: string) => index.get(stripShortcodeColons(shortcode))
    return {
      toEmoji: (shortcode: string) => getEmoji(shortcode)?.emoji ?? null,
      getEmoji,
      workspaceId: workspaceId ?? null,
    }
  }, [emojis, workspaceId])

  return <EmojiContext.Provider value={value}>{children}</EmojiContext.Provider>
}

/**
 * Hook to get emoji lookup function.
 * Returns null converter if not within EmojiProvider (shortcodes stay as-is).
 */
export function useEmojiLookup(): ToEmoji {
  const context = useContext(EmojiContext)
  if (!context) {
    return () => null
  }
  return context.toEmoji
}

const NO_ENTRY: GetEmoji = () => undefined

/** Full emoji entry by shortcode; resolves nothing outside an EmojiProvider. */
export function useEmojiEntryLookup(): GetEmoji {
  return useContext(EmojiContext)?.getEmoji ?? NO_ENTRY
}

export function useEmojiWorkspaceId(): string | null {
  return useContext(EmojiContext)?.workspaceId ?? null
}
