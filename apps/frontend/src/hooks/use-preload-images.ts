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

/** @internal Test-only: forget every retained image. */
export function resetRetainedImagesForTests(): void {
  retainedImages.clear()
}

/**
 * Preload and decode image URLs; returns true once all are decoded (or failed)
 * or the timeout expires. Decodes at most MAX_CONCURRENT in parallel to avoid
 * saturating browser connections.
 */
export function usePreloadImages(urls: string[]): boolean {
  const [resolved, setResolved] = useState(false)
  const resolvedRef = useRef(false)
  const urlKeyRef = useRef("")

  const urlKey = urls.join(",")

  useEffect(() => {
    if (urls.length === 0) return

    if (urlKey === urlKeyRef.current) return
    urlKeyRef.current = urlKey

    // Once resolved on initial load, don't block again; preload new URLs in the
    // background.
    if (resolvedRef.current) {
      urls.forEach((url) => void decodeRetained(url))
      return
    }

    let cancelled = false
    let settled = 0
    const total = urls.length
    let nextIndex = 0

    const resolve = () => {
      if (!resolvedRef.current && !cancelled) {
        resolvedRef.current = true
        setResolved(true)
      }
    }

    const settleOne = () => {
      settled++
      if (settled >= total) resolve()
      else loadNext()
    }

    const loadNext = () => {
      if (nextIndex >= total) return
      void decodeRetained(urls[nextIndex++]).then(settleOne)
    }

    const initialBatch = Math.min(MAX_CONCURRENT, total)
    for (let i = 0; i < initialBatch; i++) {
      loadNext()
    }

    const timer = setTimeout(resolve, PRELOAD_TIMEOUT_MS)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [urlKey, urls])

  return urls.length === 0 || resolved
}
