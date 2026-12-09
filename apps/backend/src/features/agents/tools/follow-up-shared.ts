import { MAX_FOLLOW_UP_HORIZON_DAYS } from "../config"

const HORIZON_MS = MAX_FOLLOW_UP_HORIZON_DAYS * 24 * 60 * 60 * 1000

export function formatLocalTime(date: Date, timeZone: string | undefined): string {
  if (!timeZone) return date.toISOString()
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(date)
  } catch {
    return date.toISOString()
  }
}

export function validateScheduledFor(scheduledFor: Date, nowMs: number): string | null {
  if (Number.isNaN(scheduledFor.getTime())) {
    return "Invalid scheduledFor — expected an ISO 8601 timestamp"
  }
  if (scheduledFor.getTime() <= nowMs) {
    return "scheduledFor must be in the future"
  }
  if (scheduledFor.getTime() > nowMs + HORIZON_MS) {
    return `scheduledFor must be within ${MAX_FOLLOW_UP_HORIZON_DAYS} days`
  }
  return null
}
