import { useEffect, useRef } from "react"

export interface PageInteractionTracker {
  getLastInteractionAt: () => number
  subscribe: (cb: () => void) => () => void
}

export function usePageInteraction(): PageInteractionTracker {
  const lastInteractionAtRef = useRef(0)
  const listenersRef = useRef(new Set<() => void>())
  const trackerRef = useRef<PageInteractionTracker>({
    getLastInteractionAt: () => lastInteractionAtRef.current,
    subscribe: (cb) => {
      listenersRef.current.add(cb)
      return () => {
        listenersRef.current.delete(cb)
      }
    },
  })

  useEffect(() => {
    if (typeof window === "undefined") return

    const handle = () => {
      lastInteractionAtRef.current = Date.now()
      for (const cb of listenersRef.current) cb()
    }

    const opts: AddEventListenerOptions = { passive: true, capture: true }
    window.addEventListener("pointerdown", handle, opts)
    window.addEventListener("keydown", handle, opts)
    window.addEventListener("touchstart", handle, opts)
    window.addEventListener("wheel", handle, opts)

    return () => {
      window.removeEventListener("pointerdown", handle, opts)
      window.removeEventListener("keydown", handle, opts)
      window.removeEventListener("touchstart", handle, opts)
      window.removeEventListener("wheel", handle, opts)
    }
  }, [])

  return trackerRef.current
}
