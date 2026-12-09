/** Carry-on decision for a Claude Code API-error transcript line, e.g. "You've hit your session limit · resets 10:20pm (Europe/Stockholm)". */

export type QuotaSignalKind = "quota-reset" | "quota-no-reset" | "transient" | "other"

export interface QuotaSignal {
  kind: QuotaSignalKind
  /** Absolute epoch ms of the quota reset; only for kind "quota-reset". */
  resetAt?: number
  /** The matched error text, trimmed, for notices and logs. */
  summary: string
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const

const RESET_RE = /resets\s+(?:([A-Za-z]+day)\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([^)]+)\)/i

function zonedFields(timestamp: number, timeZone: string): { y: number; m: number; d: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(timestamp)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ""
  return { y: Number(get("year")), m: Number(get("month")), d: Number(get("day")) }
}

function zonedTimestamp(y: number, m: number, d: number, hh: number, mm: number, timeZone: string): number {
  let guess = Date.UTC(y, m - 1, d, hh, mm)
  for (let pass = 0; pass < 2; pass++) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hour12: false,
    }).formatToParts(guess)
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0")
    const rendered = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"))
    const target = Date.UTC(y, m - 1, d, hh, mm)
    if (rendered === target) return guess
    guess += target - rendered
  }
  return guess
}

/** Resolve "resets <time> (<tz>)" to the next matching instant after `now`; undefined for an unknown timezone or no match within a week. */
export function parseResetTime(text: string, now: number): number | undefined {
  const match = RESET_RE.exec(text)
  if (!match) return undefined
  const [, weekdayRaw, hourRaw, minuteRaw, meridiem, timeZone] = match
  try {
    new Intl.DateTimeFormat("en-US", { timeZone })
  } catch {
    return undefined
  }
  const hour12 = Number(hourRaw)
  if (hour12 < 1 || hour12 > 12) return undefined
  const hh = (hour12 % 12) + (meridiem!.toLowerCase() === "pm" ? 12 : 0)
  const mm = minuteRaw ? Number(minuteRaw) : 0
  const wantedWeekday = weekdayRaw ? WEEKDAYS.indexOf(weekdayRaw.toLowerCase() as (typeof WEEKDAYS)[number]) : -1
  if (weekdayRaw && wantedWeekday === -1) return undefined

  const base = zonedFields(now, timeZone!)
  for (let dayOffset = 0; dayOffset <= 7; dayOffset++) {
    const day = new Date(Date.UTC(base.y, base.m - 1, base.d + dayOffset, 12))
    if (wantedWeekday !== -1 && day.getUTCDay() !== wantedWeekday) continue
    const candidate = zonedTimestamp(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hh, mm, timeZone!)
    if (candidate >= now - 60_000) return candidate
  }
  return undefined
}

export function classifyApiErrorText(text: string, now: number = Date.now()): QuotaSignal {
  const summary = text.trim().replace(/\s+/g, " ").slice(0, 300)
  const lower = summary.toLowerCase()

  const isUsageLimit =
    /\b(?:you'?ve hit your|reached your).{0,40}\blimit\b/i.test(summary) || lower.includes("usage limit reached")
  if (isUsageLimit) {
    const resetAt = parseResetTime(summary, now)
    if (resetAt !== undefined) return { kind: "quota-reset", resetAt, summary }
    return { kind: "quota-no-reset", summary }
  }

  if (
    lower.includes("temporarily limiting requests") ||
    lower.includes("rate limited") ||
    lower.includes("overloaded") ||
    /api error: 5\d\d/.test(lower) ||
    lower.includes("internal server error") ||
    lower.includes("unable to connect") ||
    lower.includes("socket connection was closed") ||
    lower.includes("connectionrefused")
  ) {
    return { kind: "transient", summary }
  }

  return { kind: "other", summary }
}
