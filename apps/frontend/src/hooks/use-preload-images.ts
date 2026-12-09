import { useState, useEffect, useRef } from "react"

const PRELOAD_TIMEOUT_MS = 2000
const MAX_CONCURRENT = 6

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

export function resetRetainedImagesForTests(): void {
  retainedImages.clear()
}

export function usePreloadImages(urls: string[]): boolean {
  const [resolved, setResolved] = useState(false)
  const resolvedRef = useRef(false)

  const urlKey = urls.join("\n")

  useEffect(() => {
    if (urlKey === "") return
    const list = urlKey.split("\n")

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
