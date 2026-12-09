import { PUSH_PROVIDER_OUTCOMES, type PushProviderOutcome } from "@threahq/types"
import { safeErrorCode } from "../../lib/errors"

export const PUSH_SEND_KINDS = {
  ACTIVITY: "activity",
  SAVED_REMINDER: "saved_reminder",
  REWRAP_NUDGE: "rewrap_nudge",
  SESSION_EXPIRED: "session_expired",
  TEST: "test",
  CALL_RING: "call_ring",
  CALL_RING_CANCEL: "call_ring_cancel",
} as const

export type PushSendKind = (typeof PUSH_SEND_KINDS)[keyof typeof PUSH_SEND_KINDS]

export const PUSH_SUPPRESSION_REASONS = {
  PUSH_DISABLED: "push_disabled",
  SELF: "self",
  MEMBER_ADDED: "member_added",
  PREF_NONE: "pref_none",
  PAUSED: "paused",
  QUIET_HOURS: "quiet_hours",
  MENTIONS_MODE: "mentions_mode",
  NO_SUBSCRIPTIONS: "no_subscriptions",
  SESSIONS_EXPIRED: "sessions_expired",
  NOT_PUSHABLE: "not_pushable",
  READ: "read",
  SOURCE_GONE: "source_gone",
  ACCESS_LOST: "access_lost",
  EXPIRED: "expired",
  SUPERSEDED: "superseded",
  NOT_TARGETED: "not_targeted",
} as const

export type PushSuppressionReason = (typeof PUSH_SUPPRESSION_REASONS)[keyof typeof PUSH_SUPPRESSION_REASONS]

export const PUSH_PROVIDER_FAMILIES = {
  FCM: "fcm",
  MOZILLA: "mozilla",
  APPLE: "apple",
  WINDOWS: "windows",
  OTHER: "other",
} as const

export type PushProviderFamily = (typeof PUSH_PROVIDER_FAMILIES)[keyof typeof PUSH_PROVIDER_FAMILIES]

export interface ProviderResult {
  outcome: PushProviderOutcome
  statusCode: number | null
  errorCode: string | null
}

function httpStatusOf(value: unknown): number | null {
  if (typeof value !== "object" || value === null) return null
  const statusCode = (value as { statusCode?: unknown }).statusCode
  return typeof statusCode === "number" && Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599
    ? statusCode
    : null
}

function outcomeForStatus(statusCode: number): PushProviderOutcome {
  if (statusCode >= 200 && statusCode < 300) return PUSH_PROVIDER_OUTCOMES.ACCEPTED
  if (statusCode === 404 || statusCode === 410) return PUSH_PROVIDER_OUTCOMES.REGISTRATION_GONE
  if (statusCode === 429 || statusCode >= 500) return PUSH_PROVIDER_OUTCOMES.UNREACHABLE
  return PUSH_PROVIDER_OUTCOMES.REJECTED
}

export function classifyProviderResult(settled: PromiseSettledResult<unknown>): ProviderResult {
  if (settled.status === "fulfilled") {
    const statusCode = httpStatusOf(settled.value)
    return {
      outcome: statusCode === null ? PUSH_PROVIDER_OUTCOMES.ACCEPTED : outcomeForStatus(statusCode),
      statusCode,
      errorCode: null,
    }
  }
  const statusCode = httpStatusOf(settled.reason)
  if (statusCode === null || (statusCode >= 200 && statusCode < 300)) {
    return { outcome: PUSH_PROVIDER_OUTCOMES.UNREACHABLE, statusCode, errorCode: safeErrorCode(settled.reason) }
  }
  return { outcome: outcomeForStatus(statusCode), statusCode, errorCode: null }
}

export function retryAfterMs(settled: PromiseSettledResult<unknown>, nowMs: number): number | null {
  if (settled.status !== "rejected") return null
  const reason = settled.reason
  if (typeof reason !== "object" || reason === null) return null
  const headers = (reason as { headers?: unknown }).headers
  if (typeof headers !== "object" || headers === null) return null
  const raw = Object.entries(headers).find(([name]) => name.toLowerCase() === "retry-after")?.[1]
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== "string" && typeof value !== "number") return null
  const text = String(value).trim()
  if (/^\d+$/.test(text)) return Number(text) * 1000
  const at = Date.parse(text)
  return Number.isNaN(at) ? null : Math.max(0, at - nowMs)
}

export const INVALID_REGISTRATION_RESULT: ProviderResult = {
  outcome: PUSH_PROVIDER_OUTCOMES.INVALID_REGISTRATION,
  statusCode: null,
  errorCode: null,
}

export function providerFamily(endpoint: string): PushProviderFamily {
  let host: string
  try {
    host = new URL(endpoint).hostname.toLowerCase()
  } catch {
    return PUSH_PROVIDER_FAMILIES.OTHER
  }
  if (host === "fcm.googleapis.com") return PUSH_PROVIDER_FAMILIES.FCM
  if (host.endsWith(".push.services.mozilla.com")) return PUSH_PROVIDER_FAMILIES.MOZILLA
  if (host.endsWith(".push.apple.com")) return PUSH_PROVIDER_FAMILIES.APPLE
  if (host.endsWith(".notify.windows.com")) return PUSH_PROVIDER_FAMILIES.WINDOWS
  return PUSH_PROVIDER_FAMILIES.OTHER
}
