import { createContext, useContext, useMemo, type ReactNode } from "react"
import type { EmojiEntry } from "@threahq/types"
import { buildShortcodeIndex, stripShortcodeColons } from "@/lib/emoji-picker"

export const EMOJI_PATTERN = /:([a-z0-9_+-]+):/g

type ToEmoji = (shortcode: string) => string | null
type GetEmoji = (shortcode: string) => EmojiEntry | undefined

interface EmojiContextValue {
  toEmoji: ToEmoji
  getEmoji: GetEmoji
}

const EmojiContext = createContext<EmojiContextValue | null>(null)

interface EmojiProviderProps {
  emojis: EmojiEntry[]
  children: ReactNode
}

export function EmojiProvider({ emojis, children }: EmojiProviderProps) {
  const value = useMemo<EmojiContextValue>(() => {
    const index = buildShortcodeIndex(emojis)
    const getEmoji = (shortcode: string) => index.get(stripShortcodeColons(shortcode))
    return {
      toEmoji: (shortcode: string) => getEmoji(shortcode)?.emoji ?? null,
      getEmoji,
    }
  }, [emojis])

  return <EmojiContext.Provider value={value}>{children}</EmojiContext.Provider>
}

export function useEmojiLookup(): ToEmoji {
  const context = useContext(EmojiContext)
  if (!context) {
    return () => null
  }
  return context.toEmoji
}

const NO_ENTRY: GetEmoji = () => undefined

export function useEmojiEntryLookup(): GetEmoji {
  return useContext(EmojiContext)?.getEmoji ?? NO_ENTRY
}
