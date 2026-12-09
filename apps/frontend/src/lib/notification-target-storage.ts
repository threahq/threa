import { NOTIFICATION_TARGET_CACHE } from "./sw-messages"

const TARGET_KEY = "/_notify/target"

const RESOLUTION_BASE = "https://notification-target.invalid"

export function isSameOriginPath(url: string): boolean {
  return url.startsWith("/") && new URL(url, RESOLUTION_BASE).origin === RESOLUTION_BASE
}

export interface NotificationTarget {
  url: string
  workosUserId?: string
}

export const NOTIFICATION_TARGET_TTL_MS = 60_000

export async function stashNotificationTarget(target: NotificationTarget, now: number = Date.now()): Promise<void> {
  try {
    const cache = await caches.open(NOTIFICATION_TARGET_CACHE)
    await cache.put(TARGET_KEY, new Response(JSON.stringify({ ...target, at: now })))
  } catch (error) {
    console.warn("[notify] Could not stash the notification's destination:", error)
  }
}

export async function takeNotificationTarget(now: number = Date.now()): Promise<NotificationTarget | null> {
  try {
    const cache = await caches.open(NOTIFICATION_TARGET_CACHE)
    const response = await cache.match(TARGET_KEY)
    if (!response) return null
    await cache.delete(TARGET_KEY)
    const raw = (await response.json()) as Partial<NotificationTarget> & { at?: unknown }
    if (!raw || typeof raw.url !== "string" || !isSameOriginPath(raw.url)) return null
    if (typeof raw.at !== "number" || now - raw.at > NOTIFICATION_TARGET_TTL_MS) return null
    return {
      url: raw.url,
      workosUserId: typeof raw.workosUserId === "string" ? raw.workosUserId : undefined,
    }
  } catch (error) {
    console.warn("[notify] Could not read the stashed notification destination:", error)
    return null
  }
}
