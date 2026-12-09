import { useEffect } from "react"
import { recordInteractionPresence } from "@/lib/sw-presence"
import type { PageInteractionTracker } from "@/hooks/use-page-interaction"

const PRESENCE_WRITE_THROTTLE_MS = 10_000

export function useSwPresence(pageInteraction: PageInteractionTracker): void {
  useEffect(() => {
    if (typeof window === "undefined" || !("caches" in window)) return
    let lastWriteAt = 0
    const write = () => {
      const now = Date.now()
      if (now - lastWriteAt < PRESENCE_WRITE_THROTTLE_MS) return
      lastWriteAt = now
      void recordInteractionPresence(now)
    }
    if (document.hasFocus()) write()
    return pageInteraction.subscribe(write)
  }, [pageInteraction])
}
