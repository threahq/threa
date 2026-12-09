import { PUSH_PROVIDER_OUTCOMES } from "@threahq/types"
import { PUSH_DELIVERY_STATUSES, type PushDeliverySettlement } from "./delivery-repository"
import type { ProviderResult } from "./outcome"

const PUSH_RETRY_DELAYS_MS = [30_000, 2 * 60_000, 8 * 60_000, 32 * 60_000] as const

export const PUSH_MAX_ATTEMPTS = PUSH_RETRY_DELAYS_MS.length + 1

export const PUSH_MAX_ABANDONED_CLAIMS = 3

export const PUSH_INFRASTRUCTURE_FAILURE = "infrastructure"

export interface ProviderAttemptResult extends ProviderResult {
  retryAfterMs: number | null
}

export function decideSettlement(params: {
  result: ProviderAttemptResult
  attemptsBefore: number
  nowMs: number
  deadline: Date
}): PushDeliverySettlement {
  const { result, attemptsBefore, nowMs, deadline } = params
  const recorded = { attempted: true, outcome: result.outcome, statusCode: result.statusCode }

  switch (result.outcome) {
    case PUSH_PROVIDER_OUTCOMES.ACCEPTED:
      return { kind: "terminal", status: PUSH_DELIVERY_STATUSES.ACCEPTED, reason: null, ...recorded }
    case PUSH_PROVIDER_OUTCOMES.REGISTRATION_GONE:
      return { kind: "terminal", status: PUSH_DELIVERY_STATUSES.REGISTRATION_GONE, reason: null, ...recorded }
    case PUSH_PROVIDER_OUTCOMES.REJECTED:
    case PUSH_PROVIDER_OUTCOMES.INVALID_REGISTRATION:
      return { kind: "terminal", status: PUSH_DELIVERY_STATUSES.REJECTED, reason: result.outcome, ...recorded }
    case PUSH_PROVIDER_OUTCOMES.UNREACHABLE: {
      if (attemptsBefore + 1 >= PUSH_MAX_ATTEMPTS) {
        return { kind: "terminal", status: PUSH_DELIVERY_STATUSES.FAILED, reason: "max_attempts", ...recorded }
      }
      const delayMs = Math.max(PUSH_RETRY_DELAYS_MS[attemptsBefore]!, result.retryAfterMs ?? 0)
      const nextAttemptAt = new Date(nowMs + delayMs)
      if (nextAttemptAt.getTime() >= deadline.getTime()) {
        return { kind: "terminal", status: PUSH_DELIVERY_STATUSES.EXPIRED, reason: "retry_window_closed", ...recorded }
      }
      return { kind: "retry", nextAttemptAt, outcome: result.outcome, statusCode: result.statusCode }
    }
  }
}
