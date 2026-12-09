import { PRESENCE_INTERACTION_WINDOW_MS } from "@threahq/types"

export const PRESENCE_CACHE = "threa-presence"
const PRESENCE_KEY = "https://threa.local/__presence__/last-interaction"

export function isWithinPresenceWindow(lastInteractionAt: number | null, now: number): boolean {
  return lastInteractionAt !== null && now - lastInteractionAt < PRESENCE_INTERACTION_WINDOW_MS
}

export async function recordInteractionPresence(now: number = Date.now()): Promise<void> {
  try {
    const cache = await caches.open(PRESENCE_CACHE)
    await cache.put(PRESENCE_KEY, new Response(String(now)))
  } catch {}
}

async function readInteractionPresence(): Promise<number | null> {
  try {
    const cache = await caches.open(PRESENCE_CACHE)
    const res = await cache.match(PRESENCE_KEY)
    if (!res) return null
    const value = Number(await res.text())
    return Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

export async function isDevicePresent(now: number = Date.now()): Promise<boolean> {
  return isWithinPresenceWindow(await readInteractionPresence(), now)
}

export { PRESENCE_INTERACTION_WINDOW_MS }
