import { useEffect, useSyncExternalStore } from "react"
import { linkFaviconUrl } from "@/api"

interface FaviconProbe {
  status: "pending" | "loaded" | "missing"
  retried: boolean
}

// A doc can start linking a host whose icon is already cached: the icon is served once the doc saves, which nothing
// announces, so a missed icon is asked once more after a doc has had time to save.
const FAVICON_RETRY_MS = 5_000

// INV-9 exception: every surface drawing a link (messages, composer, edits, docs) reads one probe per icon, so the
// server is asked once and an announced icon redraws them all together.
const probes = new Map<string, FaviconProbe>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

function probe(src: string, retried: boolean): void {
  const entry: FaviconProbe = { status: "pending", retried }
  probes.set(src, entry)
  const image = new Image()
  image.addEventListener("load", () => {
    if (probes.get(src) !== entry) return
    entry.status = "loaded"
    notify()
  })
  image.addEventListener("error", () => {
    if (probes.get(src) !== entry) return
    entry.status = "missing"
    notify()
    if (!entry.retried) {
      setTimeout(() => {
        if (probes.get(src) === entry) probe(src, true)
      }, FAVICON_RETRY_MS)
    }
  })
  image.src = src
}

/** Whether the icon at `src` has loaded; a link draws the globe until it has. */
export function isLinkFaviconLoaded(src: string): boolean {
  return probes.get(src)?.status === "loaded"
}

/** Asks for the icon unless it was already asked for. */
export function requestLinkFavicon(src: string): void {
  if (!probes.has(src)) probe(src, false)
}

export function subscribeLinkFavicons(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Asks again for the icons of these hosts (every host when null) that have not loaded: they may exist now. */
export function refreshLinkFavicons(workspaceId: string, hosts: readonly string[] | null): void {
  const srcs = hosts && new Set(hosts.map((host) => linkFaviconUrl(workspaceId, host)))
  for (const [src, entry] of probes) {
    if (entry.status !== "loaded" && (srcs ? srcs.has(src) : src.startsWith(linkFaviconUrl(workspaceId, "")))) {
      probe(src, entry.retried)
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
    const entry = probes.get(src)
    const firstAsk = !entry || (entry.status === "pending" && !entry.retried)
    return firstAsk || entry.status === "loaded"
  })
  useEffect(() => {
    if (src) requestLinkFavicon(src)
  }, [src])
  return drawn ? src : null
}

/** @internal Test-only reset of the shared probes. */
export function resetLinkFaviconsForTests(): void {
  probes.clear()
}
