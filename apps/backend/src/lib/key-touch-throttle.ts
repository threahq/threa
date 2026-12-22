const TOUCH_INTERVAL_MS = 60_000

export class KeyTouchThrottle {
  private readonly lastTouchedAt = new Map<string, number>()

  shouldTouch(key: string): boolean {
    const now = Date.now()
    const previous = this.lastTouchedAt.get(key)
    if (previous !== undefined && now - previous < TOUCH_INTERVAL_MS) return false

    this.lastTouchedAt.set(key, now)
    return true
  }
}
