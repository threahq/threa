import { useEffect } from "react"

export function unloadMedia(media: HTMLMediaElement): void {
  media.pause()
  media.removeAttribute("src")
  media.load()
}

export function useUnloadOnUnmount(media: HTMLMediaElement | null): void {
  useEffect(() => {
    if (!media) return
    return () => {
      if (!media.isConnected) unloadMedia(media)
    }
  }, [media])
}
