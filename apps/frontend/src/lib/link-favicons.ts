import { useEffect, useSyncExternalStore } from "react"
import { linkFaviconUrl } from "@/api"
import { createImageProbes } from "./image-probes"

// A doc can start linking a host whose icon is already cached: the icon is served once the doc saves, which nothing
// announces, so a missed icon is asked once more after a doc has had time to save.
const FAVICON_RETRY_MS = 5_000

// INV-9 exception: every surface drawing a link (messages, composer, edits, docs) reads one probe per icon, so the
// server is asked once and an announced icon redraws them all together.
const favicons = createImageProbes()
const retried = new Set<string>()

function probe(src: string): void {
  favicons.probe(src, (isCurrent) => {
    if (retried.has(src)) return
    setTimeout(() => {
      if (!isCurrent()) return
      retried.add(src)
      probe(src)
    }, FAVICON_RETRY_MS)
  })
}

/** Whether the icon at `src` has loaded; a link draws the globe until it has. */
export const isLinkFaviconLoaded = favicons.isLoaded

/** Asks for the icon unless it was already asked for. */
export function requestLinkFavicon(src: string): void {
  if (favicons.status(src) === undefined) probe(src)
}

export const subscribeLinkFavicons = favicons.subscribe

/** Asks again for the icons of these hosts (every host when null) that have not loaded: they may exist now. */
export function refreshLinkFavicons(workspaceId: string, hosts: readonly string[] | null): void {
  const srcs = hosts && new Set(hosts.map((host) => linkFaviconUrl(workspaceId, host)))
  for (const src of [...favicons.srcs()]) {
    if (favicons.status(src) !== "loaded" && (srcs ? srcs.has(src) : src.startsWith(linkFaviconUrl(workspaceId, "")))) {
      probe(src)
    }
  }
}

/**
 * The icon to draw for a link, or null for the globe. Drawn during the first ask, so a cached icon paints at once; the
 * image falls back to the globe itself if it is missing.
 */
export function useLinkFavicon(src: string | null): string | null {
  const drawn = useSyncExternalStore(subscribeLinkFavicons, () => {
    if (src === null) return false
    const status = favicons.status(src)
    const firstAsk = status === undefined || (status === "pending" && !retried.has(src))
    return firstAsk || status === "loaded"
  })
  useEffect(() => {
    if (src) requestLinkFavicon(src)
  }, [src])
  return drawn ? src : null
}

/** @internal Test-only reset of the shared probes. */
export function resetLinkFaviconsForTests(): void {
  favicons.clear()
  retried.clear()
}
