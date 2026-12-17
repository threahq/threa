import { useLayoutEffect, useRef, useState } from "react"
import { fitEmojiListHeight, recentSectionFits } from "@/lib/emoji-picker"

export interface EmojiListFit {
  recentRef: React.RefObject<HTMLDivElement | null>
  barRef: React.RefObject<HTMLDivElement | null>
  footerRef: React.RefObject<HTMLDivElement | null>
  listHeight: number
  showRecent: boolean
}

export function useEmojiListFit(availableHeight: number | null, hasRecent: boolean): EmojiListFit {
  const recentRef = useRef<HTMLDivElement | null>(null)
  const barRef = useRef<HTMLDivElement | null>(null)
  const footerRef = useRef<HTMLDivElement | null>(null)
  const lastRecentHeight = useRef(0)
  const [chrome, setChrome] = useState({ recent: 0, bar: 0, footer: 0 })

  useLayoutEffect(() => {
    if (recentRef.current) lastRecentHeight.current = recentRef.current.offsetHeight
    const recent = lastRecentHeight.current
    const bar = barRef.current?.offsetHeight ?? 0
    const footer = footerRef.current?.offsetHeight ?? 0
    setChrome((prev) =>
      prev.recent === recent && prev.bar === bar && prev.footer === footer ? prev : { recent, bar, footer }
    )
  })

  const recentHeight = hasRecent ? chrome.recent : 0
  const fixedChrome = chrome.bar + chrome.footer
  const showRecent = hasRecent && recentSectionFits(availableHeight, recentHeight, fixedChrome)
  const listHeight = fitEmojiListHeight(availableHeight, (showRecent ? recentHeight : 0) + fixedChrome)

  return { recentRef, barRef, footerRef, listHeight, showRecent }
}
