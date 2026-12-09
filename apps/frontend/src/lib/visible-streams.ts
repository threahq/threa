import { PRESENCE_CACHE } from "./sw-presence"

const VISIBLE_STREAMS_KEY = "https://threa.local/__presence__/visible-streams"

export interface VisibleStreamRegistry {
  register(streamKeys: readonly string[]): () => void
  republish(): void
  snapshot(): string[]
}

export function createVisibleStreamRegistry(publish: (streamKeys: string[]) => void): VisibleStreamRegistry {
  const counts = new Map<string, number>()
  let queued = false

  const flush = () => {
    queued = false
    publish([...counts.keys()].sort())
  }
  const schedule = () => {
    if (queued) return
    queued = true
    queueMicrotask(flush)
  }

  return {
    register(streamKeys: readonly string[]): () => void {
      for (const key of streamKeys) counts.set(key, (counts.get(key) ?? 0) + 1)
      schedule()
      let released = false
      return () => {
        if (released) return
        released = true
        for (const key of streamKeys) {
          const next = (counts.get(key) ?? 1) - 1
          if (next <= 0) counts.delete(key)
          else counts.set(key, next)
        }
        schedule()
      }
    },
    republish: schedule,
    snapshot: () => [...counts.keys()].sort(),
  }
}

export async function publishVisibleStreams(streamKeys: string[]): Promise<void> {
  try {
    const cache = await caches.open(PRESENCE_CACHE)
    await cache.put(VISIBLE_STREAMS_KEY, new Response(JSON.stringify(streamKeys)))
  } catch {}
}

export async function readVisibleStreams(): Promise<ReadonlySet<string>> {
  try {
    const cache = await caches.open(PRESENCE_CACHE)
    const res = await cache.match(VISIBLE_STREAMS_KEY)
    if (!res) return new Set()
    const parsed = (await res.json()) as unknown
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((value): value is string => typeof value === "string"))
  } catch {
    return new Set()
  }
}
