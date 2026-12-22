export const API_KEY_LAST_USED_TOUCH_INTERVAL_MS = 60_000

const MAX_TRACKED_KEYS = 1024

export class KeyTouchThrottle {
  private readonly lastTouchedAt = new Map<string, number>()
  private nextPruneAt = 0

  constructor(
    private readonly intervalMs: number = API_KEY_LAST_USED_TOUCH_INTERVAL_MS,
    private readonly now: () => number = () => Date.now()
  ) {}

  shouldTouch(key: string): boolean {
    const now = this.now()
    const previous = this.lastTouchedAt.get(key)
    if (previous !== undefined && now - previous < this.intervalMs) return false

    this.lastTouchedAt.set(key, now)
    if (this.lastTouchedAt.size > MAX_TRACKED_KEYS && now >= this.nextPruneAt) {
      this.nextPruneAt = now + this.intervalMs
      for (const [trackedKey, touchedAt] of this.lastTouchedAt) {
        if (now - touchedAt >= this.intervalMs) this.lastTouchedAt.delete(trackedKey)
      }
    }
    return true
  }
}
