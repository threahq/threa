export type ImageProbeStatus = "pending" | "loaded" | "missing"

export interface ImageProbes {
  status(src: string): ImageProbeStatus | undefined
  isLoaded(src: string): boolean
  /** Loads the image afresh. `onMissing` runs if this load fails; `isCurrent` turns false once a newer load starts. */
  probe(src: string, onMissing?: (isCurrent: () => boolean) => void): void
  /** Loads the image unless it was already asked for. */
  request(src: string): void
  srcs(): IterableIterator<string>
  subscribe(listener: () => void): () => void
  clear(): void
}

/**
 * Tracks whether images have loaded, for surfaces that cannot fall back when an image fails, such as a CSS background
 * in editable text. Each image is asked for once per probe; every settled probe notifies the subscribers.
 */
export function createImageProbes(): ImageProbes {
  const probes = new Map<string, { status: ImageProbeStatus }>()
  const listeners = new Set<() => void>()

  const probe: ImageProbes["probe"] = (src, onMissing) => {
    const entry: { status: ImageProbeStatus } = { status: "pending" }
    probes.set(src, entry)
    const isCurrent = () => probes.get(src) === entry
    const settle = (status: ImageProbeStatus) => () => {
      if (!isCurrent()) return
      entry.status = status
      for (const listener of listeners) listener()
      if (status === "missing") onMissing?.(isCurrent)
    }
    const image = new Image()
    image.addEventListener("load", settle("loaded"))
    image.addEventListener("error", settle("missing"))
    image.src = src
  }

  return {
    status: (src) => probes.get(src)?.status,
    isLoaded: (src) => probes.get(src)?.status === "loaded",
    probe,
    request: (src) => {
      if (!probes.has(src)) probe(src)
    },
    srcs: () => probes.keys(),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    clear: () => probes.clear(),
  }
}
