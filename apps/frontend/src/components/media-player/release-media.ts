import { useEffect } from "react"

/**
 * Browsers hand a tab the system media controls (media keys, headphone buttons, the OS "now playing"
 * widget) for as long as it holds a media element that has played and still has a source loaded, even
 * when paused or detached. Unloading the source is the only way to hand those controls back.
 */
export function unloadMedia(media: HTMLMediaElement): void {
  media.pause()
  media.removeAttribute("src")
  media.load()
}

/** Unloads the element once React removes it, so a closed player stops holding the media controls. */
export function useUnloadOnUnmount(media: HTMLMediaElement | null): void {
  useEffect(() => {
    if (!media) return
    // StrictMode replays effects on a still-mounted element; only a removed one is unloaded.
    return () => {
      if (!media.isConnected) unloadMedia(media)
    }
  }, [media])
}
