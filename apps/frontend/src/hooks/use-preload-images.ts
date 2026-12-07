import { useState, useEffect, useRef } from "react"

const PRELOAD_TIMEOUT_MS = 2000
const MAX_CONCURRENT = 6

// Held for the page's lifetime so a later <img> with the same URL is served from the document's image cache.
const retainedImages = new Map<string, HTMLImageElement>()

function decodeRetained(url: string): Promise<void> {
  let img = retainedImages.get(url)
  if (!img) {
    img = new Image()
    img.src = url
    retainedImages.set(url, img)
  }
  return img.decode().catch(() => {})
}

/** Resolves once every URL is decoded or has failed, or after the preload timeout. */
export function decodeImages(urls: string[]): Promise<void> {
  if (urls.length === 0) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, PRELOAD_TIMEOUT_MS)
    void Promise.all(urls.map(decodeRetained)).then(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/** @internal Test-only: forget every retained image. */
export function resetRetainedImagesForTests(): void {
  retainedImages.clear()
}

/**
 * Preload and decode image URLs; returns true for an empty list, and for a
 * list once all are decoded (or failed) or the timeout expires. Decodes at most
 * MAX_CONCURRENT in parallel to avoid saturating browser connections.
 */
export function usePreloadImages(urls: string[]): boolean {
  const [resolved, setResolved] = useState(false)
  const resolvedRef = useRef(false)

  // A URL cannot hold a line break, so the joined list is the effect's identity and its input: a new array with the
  // same URLs must not restart, or cancel, a load in flight.
  const urlKey = urls.join("\n")

  useEffect(() => {
    if (urlKey === "") return
    const list = urlKey.split("\n")

    // Once resolved on initial load, don't block again; preload new URLs in the
    // background.
    if (resolvedRef.current) {
      list.forEach((url) => void decodeRetained(url))
      return
    }

    let cancelled = false
    let settled = 0
    let nextIndex = 0

    const resolve = () => {
      if (cancelled) return
      resolvedRef.current = true
      setResolved(true)
    }

    const loadNext = () => {
      if (nextIndex >= list.length) return
      void decodeRetained(list[nextIndex++]).then(() => {
        settled++
        if (settled >= list.length) resolve()
        else loadNext()
      })
    }

    const initialBatch = Math.min(MAX_CONCURRENT, list.length)
    for (let i = 0; i < initialBatch; i++) {
      loadNext()
    }

    const timer = setTimeout(resolve, PRELOAD_TIMEOUT_MS)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [urlKey])

  return urls.length === 0 || resolved
}
