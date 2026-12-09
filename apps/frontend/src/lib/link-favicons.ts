import { useEffect, useSyncExternalStore } from "react"
import { linkFaviconUrl } from "@/api"

interface FaviconProbe {
  status: "pending" | "loaded" | "missing"
  retried: boolean
}

const FAVICON_RETRY_MS = 5_000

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

export function isLinkFaviconLoaded(src: string): boolean {
  return probes.get(src)?.status === "loaded"
}

export function requestLinkFavicon(src: string): void {
  if (!probes.has(src)) probe(src, false)
}

export function subscribeLinkFavicons(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function refreshLinkFavicons(workspaceId: string, hosts: readonly string[] | null): void {
  const srcs = hosts && new Set(hosts.map((host) => linkFaviconUrl(workspaceId, host)))
  for (const [src, entry] of probes) {
    if (entry.status !== "loaded" && (srcs ? srcs.has(src) : src.startsWith(linkFaviconUrl(workspaceId, "")))) {
      probe(src, entry.retried)
    }
  }
}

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

export function resetLinkFaviconsForTests(): void {
  probes.clear()
}
