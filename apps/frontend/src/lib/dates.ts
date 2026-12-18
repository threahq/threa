import {
  format,
  subDays,
  subWeeks,
  subMonths,
  subYears,
  addDays,
  addWeeks,
  addMonths,
  isSameDay as dateFnsIsSameDay,
  differenceInDays,
  startOfDay,
} from "date-fns"
import type { DateFormat, TimeFormat } from "@threahq/types"

const DATE_FORMAT_MAP: Record<DateFormat, string> = {
  "YYYY-MM-DD": "yyyy-MM-dd",
  "DD/MM/YYYY": "dd/MM/yyyy",
  "MM/DD/YYYY": "MM/dd/yyyy",
}

interface DatePrefs {
  dateFormat?: DateFormat
}

export interface TimePrefs {
  timeFormat?: TimeFormat
  timezone?: string
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function cachedFormatter(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale ?? ""}|${JSON.stringify(options)}`
  let formatter = formatters.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options)
    formatters.set(key, formatter)
  }
  return formatter
}

function formatLocalDate(date: Date, options: Intl.DateTimeFormatOptions): string {
  if (Number.isNaN(date.getTime())) return date.toLocaleDateString(undefined, options)
  const localDay = new Date(0)
  localDay.setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate())
  return cachedFormatter(undefined, { ...options, timeZone: "UTC" }).format(localDay)
}

export function deviceTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

export function formatWeekdayName(date: Date): string {
  return cachedFormatter(undefined, { weekday: "long" }).format(date)
}

export function formatShortMonthDay(date: Date, withYear: boolean): string {
  return cachedFormatter(
    undefined,
    withYear ? { month: "short", day: "numeric", year: "numeric" } : { month: "short", day: "numeric" }
  ).format(date)
}

export function formatMonthYear(month: string): string {
  const [year, monthNumber] = month.split("-").map(Number)
  return cachedFormatter(undefined, { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, monthNumber - 1, 1))
  )
}

export function formatShortMonth(month: string, withYear: boolean): string {
  const [year, monthNumber] = month.split("-").map(Number)
  return cachedFormatter(
    undefined,
    withYear ? { month: "short", year: "2-digit", timeZone: "UTC" } : { month: "short", timeZone: "UTC" }
  ).format(new Date(Date.UTC(year, monthNumber - 1, 1)))
}

export function formatISODate(date: Date): string {
  return format(date, "yyyy-MM-dd")
}

export function formatDisplayDate(date: Date, prefs?: DatePrefs): string {
  const dateFormat = prefs?.dateFormat ?? "YYYY-MM-DD"
  return format(date, DATE_FORMAT_MAP[dateFormat])
}

export function formatTime(date: Date, prefs?: TimePrefs): string {
  return format(date, prefs?.timeFormat === "12h" ? "h:mm a" : "HH:mm")
}

export { isSameDay as dateFnsIsSameDay }

export function isSameDay(a: Date, b: Date): boolean {
  return dateFnsIsSameDay(a, b)
}

export function localStartOfDayMs(date: Date): number {
  return startOfDay(date).getTime()
}

interface RelativeTimeOptions {
  terse?: boolean
}

export function formatRelativeTime(
  date: Date,
  now: Date = new Date(),
  prefs?: TimePrefs,
  options?: RelativeTimeOptions
): string {
  const terse = options?.terse ?? false

  if (terse) {
    return formatRelativeTimeTerse(date, now)
  }

  return formatRelativeTimeVerbose(date, now, prefs)
}

function formatRelativeTimeVerbose(date: Date, now: Date, prefs?: TimePrefs): string {
  const time = formatTime(date, prefs)

  if (isSameDay(date, now)) {
    return time
  }

  const daysAgo = differenceInDays(startOfDay(now), startOfDay(date))

  if (daysAgo === 1) {
    return `yesterday ${time}`
  }

  if (daysAgo < 7 && daysAgo > 0) {
    const dayName = formatLocalDate(date, { weekday: "long" })
    return `${dayName} ${time}`
  }

  if (date.getFullYear() === now.getFullYear()) {
    const monthDay = formatLocalDate(date, { month: "long", day: "numeric" })
    return `${monthDay} ${time}`
  }

  const fullDate = formatLocalDate(date, {
    month: "long",
    day: "numeric",
    year: "numeric",
  })
  return `${fullDate} ${time}`
}

function formatRelativeTimeTerse(date: Date, now: Date): string {
  const diffMs = now.getTime() - date.getTime()
  const diffSec = Math.floor(diffMs / 1000)
  const diffMin = Math.floor(diffSec / 60)
  const diffHour = Math.floor(diffMin / 60)

  if (diffSec < 60) {
    return "now"
  }

  if (diffMin < 60) {
    return `${diffMin}m ago`
  }

  if (diffHour < 24) {
    return `${diffHour}h ago`
  }

  const daysAgo = differenceInDays(startOfDay(now), startOfDay(date))

  if (daysAgo === 1) {
    return "yesterday"
  }

  if (daysAgo < 7 && daysAgo > 0) {
    return formatLocalDate(date, { weekday: "short" })
  }

  if (date.getFullYear() === now.getFullYear()) {
    return formatLocalDate(date, { month: "short", day: "numeric" })
  }

  return formatLocalDate(date, {
    month: "short",
    day: "numeric",
    year: "2-digit",
  })
}

export function formatFullDateTime(date: Date, prefs?: TimePrefs): string {
  const datePart = formatLocalDate(date, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  })
  const timePart = formatTime(date, prefs)
  return `${datePart}, ${timePart}`
}

export function formatDayDivider(date: Date, now: Date = new Date()): string {
  if (isSameDay(date, now)) return "Today"

  const daysAgo = differenceInDays(startOfDay(now), startOfDay(date))
  if (daysAgo === 1) return "Yesterday"

  if (date.getFullYear() === now.getFullYear()) {
    return formatLocalDate(date, { weekday: "long", month: "long", day: "numeric" })
  }
  return formatLocalDate(date, { weekday: "long", year: "numeric", month: "long", day: "numeric" })
}

function calendarDayInZone(date: Date, timezone: string | undefined): { y: number; m: number; d: number } {
  if (!timezone) {
    return { y: date.getFullYear(), m: date.getMonth(), d: date.getDate() }
  }
  const parts = cachedFormatter("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date)
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0)
  return { y: get("year"), m: get("month") - 1, d: get("day") }
}

function sameCalendarDay(a: Date, b: Date, timezone: string | undefined): boolean {
  const dayA = calendarDayInZone(a, timezone)
  const dayB = calendarDayInZone(b, timezone)
  return dayA.y === dayB.y && dayA.m === dayB.m && dayA.d === dayB.d
}

function calendarDaysBetween(from: Date, to: Date, timezone: string | undefined): number {
  if (!timezone) {
    return differenceInDays(startOfDay(to), startOfDay(from))
  }
  const a = calendarDayInZone(from, timezone)
  const b = calendarDayInZone(to, timezone)
  const aDate = new Date(Date.UTC(a.y, a.m, a.d))
  const bDate = new Date(Date.UTC(b.y, b.m, b.d))
  return Math.round((bDate.getTime() - aDate.getTime()) / 86_400_000)
}

export function formatFutureTime(date: Date, now: Date = new Date(), prefs?: TimePrefs): string {
  const deltaMs = date.getTime() - now.getTime()
  const tz = prefs?.timezone

  if (deltaMs < 60 * 60_000) {
    const mins = Math.max(0, Math.ceil(deltaMs / 60_000))
    return `${mins}m`
  }

  const timeStr = formatTimeInZone(date, prefs)

  if (sameCalendarDay(date, now, tz)) {
    return timeStr
  }

  const daysAhead = calendarDaysBetween(now, date, tz)
  if (daysAhead === 1) return `tomorrow ${timeStr}`
  if (daysAhead >= 2 && daysAhead <= 6) {
    return `${formatPartInZone(date, tz, { weekday: "short" })} ${timeStr}`
  }

  const sameYear = calendarDayInZone(date, tz).y === calendarDayInZone(now, tz).y
  if (sameYear) {
    return `${formatPartInZone(date, tz, { month: "short", day: "numeric" })} ${timeStr}`
  }
  return `${formatPartInZone(date, tz, { month: "short", day: "numeric", year: "2-digit" })} ${timeStr}`
}

export function formatDueDate(date: Date, now: Date = new Date(), prefs?: Pick<TimePrefs, "timeFormat">): string {
  const time = formatTime(date, prefs)
  const days = calendarDaysBetween(now, date, undefined)
  const day = date.getFullYear() === now.getFullYear() ? format(date, "MMM d") : format(date, "MMM d, yyyy")
  if (date.getTime() < now.getTime()) {
    return days === 0 ? `Overdue since ${time}` : `Overdue since ${day} ${time}`
  }
  if (days === 0) return `Due ${time}`
  if (days === 1) return `Due tomorrow ${time}`
  if (days <= 6) return `Due ${format(date, "EEE")} ${time}`
  return `Due ${day} ${time}`
}

function formatTimeInZone(date: Date, prefs?: TimePrefs): string {
  if (!prefs?.timezone) return formatTime(date, prefs)
  const opts: Intl.DateTimeFormatOptions = {
    timeZone: prefs.timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: prefs.timeFormat === "12h",
  }
  return cachedFormatter(prefs.timeFormat === "12h" ? "en-US" : "en-GB", opts).format(date)
}

function formatPartInZone(date: Date, timezone: string | undefined, opts: Intl.DateTimeFormatOptions): string {
  if (!timezone) {
    if (opts.weekday === "short") return format(date, "EEE")
    if (opts.year === "2-digit") return format(date, "MMM d, yy")
    return format(date, "MMM d")
  }
  return cachedFormatter("en-US", { timeZone: timezone, ...opts }).format(date)
}

export interface DatePreset {
  id: string
  label: string
  date: Date
}

export function getPastDatePresets(now: Date = new Date()): DatePreset[] {
  return [
    { id: "today", label: "Today", date: now },
    { id: "yesterday", label: "Yesterday", date: subDays(now, 1) },
    { id: "last-week", label: "Last week", date: subWeeks(now, 1) },
    { id: "last-month", label: "Last month", date: subMonths(now, 1) },
    { id: "last-3-months", label: "Last 3 months", date: subMonths(now, 3) },
    { id: "last-year", label: "Last year", date: subYears(now, 1) },
  ]
}

export function getFutureDatePresets(now: Date = new Date()): DatePreset[] {
  return [
    { id: "tomorrow", label: "Tomorrow", date: addDays(now, 1) },
    { id: "next-week", label: "Next week", date: addWeeks(now, 1) },
    { id: "next-month", label: "Next month", date: addMonths(now, 1) },
    { id: "today", label: "Today", date: now },
    { id: "yesterday", label: "Yesterday", date: subDays(now, 1) },
    { id: "last-week", label: "Last week", date: subWeeks(now, 1) },
  ]
}

export function formatFireTime(date: Date): string {
  const day = formatLocalDate(date, { weekday: "short", month: "short", day: "numeric" })
  return `${day} at ${formatTime(date)}`
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0ms"
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = Math.floor(seconds % 60)
  return `${minutes}m ${remainingSeconds}s`
}

const padTwo = (n: number) => String(n).padStart(2, "0")

export function formatClock(seconds: number, reference = seconds): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const withHours = h > 0 || (Number.isFinite(reference) && reference >= 3600)
  return withHours ? `${h}:${padTwo(m)}:${padTwo(total % 60)}` : `${m}:${padTwo(total % 60)}`
}

export function toDateInputValue(date: Date): string {
  return `${date.getFullYear()}-${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())}`
}

export function toTimeInputValue(date: Date): string {
  return `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`
}

export function parseLocalDateTime(dateStr: string, timeStr: string): Date | null {
  if (!dateStr || !timeStr) return null
  const parsed = new Date(`${dateStr}T${timeStr}`)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

export function localStartOfDayISO(dateStr: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null
  return parseLocalDateTime(dateStr, "00:00")?.toISOString() ?? null
}

export function formatSendCountdown(date: Date, now: Date = new Date(), prefs?: TimePrefs): string {
  const deltaMs = date.getTime() - now.getTime()
  if (deltaMs <= 60_000) return "Sending soon"
  return formatFutureTime(date, now, prefs)
}

export { subDays, subWeeks, subMonths, subYears, addDays, addWeeks, addMonths }
