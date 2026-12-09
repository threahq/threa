import { logger } from "@threahq/backend-common"
import type { SlackMethod } from "./types"

const TIER_2_MS = 3_000
const TIER_3_MS = 1_200
const TIER_4_MS = 600

/**
 * The gap between two calls of one method. Slack's tiers allow about 20, 50 and 100 calls a minute per method, per
 * workspace, per app (/apis/web-api/rate-limits); these spacings stay under them. `auth.test` and `oauth.v2.access`
 * run once per install and take the tightest spacing.
 */
export const SLACK_METHOD_SPACING_MS: Record<SlackMethod, number> = {
  "users.list": TIER_2_MS,
  "conversations.history": TIER_3_MS,
  "conversations.replies": TIER_3_MS,
  "conversations.info": TIER_3_MS,
  "users.conversations": TIER_3_MS,
  "conversations.members": TIER_4_MS,
  "users.info": TIER_4_MS,
  "auth.test": TIER_4_MS,
  "oauth.v2.access": TIER_4_MS,
  // Once per Socket Mode connection, hours apart while it holds; the socket's own backoff paces a failing reconnect.
  "apps.connections.open": TIER_2_MS,
}

/** Slack answered 429; the method may be called again after `retryAfterMs`. */
export class SlackRateLimitedError extends Error {
  constructor(
    readonly method: SlackMethod,
    readonly retryAfterMs: number
  ) {
    super(`Slack rate-limited ${method}; retry after ${retryAfterMs} ms`)
    this.name = "SlackRateLimitedError"
  }
}

/**
 * Runs one call per method at a time, spaced by the method's tier. A 429 pauses that method for its `Retry-After` and
 * retries the same call, so a caller only ever sees the eventual answer. Other methods keep their own pace.
 * In-process, so the bridge runs one replica.
 */
export class MethodLimiter {
  private readonly spacingMs: Record<SlackMethod, number>
  private readonly tails = new Map<SlackMethod, Promise<unknown>>()
  private readonly nextAllowedAt = new Map<SlackMethod, number>()

  constructor(options: { spacingMs?: Record<SlackMethod, number> } = {}) {
    this.spacingMs = options.spacingMs ?? SLACK_METHOD_SPACING_MS
  }

  run<T>(method: SlackMethod, call: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(method) ?? Promise.resolve()).then(() => this.attempt(method, call))
    this.tails.set(
      method,
      // INV-11-allow: the caller awaits result and sees its failure, the tail only orders the next call
      result.catch(() => undefined)
    )
    return result
  }

  private async attempt<T>(method: SlackMethod, call: () => Promise<T>): Promise<T> {
    for (;;) {
      const waitMs = (this.nextAllowedAt.get(method) ?? 0) - Date.now()
      if (waitMs > 0) await Bun.sleep(waitMs)
      this.nextAllowedAt.set(method, Date.now() + this.spacingMs[method])
      try {
        return await call()
      } catch (error) {
        if (!(error instanceof SlackRateLimitedError)) throw error
        logger.warn({ method, retryAfterMs: error.retryAfterMs }, "Slack rate limit hit; pausing the method")
        this.nextAllowedAt.set(method, Date.now() + error.retryAfterMs)
      }
    }
  }
}
