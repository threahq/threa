import {
  type WorkSchedule,
  type Weekday,
  type StatusDuration,
  DEFAULT_WORK_SCHEDULE,
  startOfWorkForDay,
  firstWorkingWeekday,
  isWorkingDay,
} from "@threahq/types"

export type ReminderPreset = { label: string } & StatusDuration

export const REMINDER_PRESETS: ReminderPreset[] = [
  { label: "In 15 minutes", kind: "duration", minutes: 15 },
  { label: "In 1 hour", kind: "duration", minutes: 60 },
  { label: "In 3 hours", kind: "duration", minutes: 180 },
  { label: "Tomorrow morning", kind: "calendar", calendar: "tomorrow-start" },
  { label: "Next week", kind: "calendar", calendar: "next-week-start" },
]

function calendarInZone(date: Date, timezone: string): { y: number; m: number; d: number; weekday: number } {
  // eslint-disable-next-line threa/dates-via-lib-dates -- zoned calendar arithmetic reads date parts in the user's zone; nothing is displayed
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(date)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ""
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
  return {
    y: Number(get("year")),
    m: Number(get("month")) - 1,
    d: Number(get("day")),
    weekday: weekdayMap[get("weekday")] ?? 0,
  }
}

function buildZonedDate(timezone: string, y: number, m: number, d: number, hours: number, minutes: number): Date {
  let candidate = new Date(Date.UTC(y, m, d, hours, minutes))
  const readLocal = (date: Date) => {
    // eslint-disable-next-line threa/dates-via-lib-dates -- zoned calendar arithmetic reads date parts in the user's zone; nothing is displayed
    const p = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(date)
    const g = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0)
    return new Date(Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute")))
  }
  const offset1 = readLocal(candidate).getTime() - candidate.getTime()
  candidate = new Date(candidate.getTime() - offset1)
  const offset2 = readLocal(candidate).getTime() - candidate.getTime()
  if (offset2 !== offset1) {
    candidate = new Date(candidate.getTime() - (offset2 - offset1))
  }
  return candidate
}

type CalendarDay = { y: number; m: number; d: number; weekday: number }

function shiftCalendarDay(day: CalendarDay, delta: number): CalendarDay {
  const shifted = new Date(Date.UTC(day.y, day.m, day.d + delta))
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth(),
    d: shifted.getUTCDate(),
    weekday: (((day.weekday + delta) % 7) + 7) % 7,
  }
}

function startOfWorkInstant(timezone: string, schedule: WorkSchedule, day: CalendarDay): Date {
  const minutes = startOfWorkForDay(schedule, day.weekday as Weekday)
  return buildZonedDate(timezone, day.y, day.m, day.d, Math.floor(minutes / 60), minutes % 60)
}

function nextWeekStart(now: Date, timezone: string, schedule: WorkSchedule): Date {
  const today = calendarInZone(now, timezone)
  const startWeekday = firstWorkingWeekday(schedule) ?? 1
  const daysUntil = today.weekday === startWeekday ? 7 : (startWeekday - today.weekday + 7) % 7 || 7
  return startOfWorkInstant(timezone, schedule, shiftCalendarDay(today, daysUntil))
}

function tomorrowStart(now: Date, timezone: string, schedule: WorkSchedule): Date {
  return startOfWorkInstant(timezone, schedule, shiftCalendarDay(calendarInZone(now, timezone), 1))
}

function nextWorkingDayStart(now: Date, timezone: string, schedule: WorkSchedule): Date {
  let day = shiftCalendarDay(calendarInZone(now, timezone), 1)
  for (let i = 0; i < 7 && !isWorkingDay(schedule, day.weekday as Weekday); i++) {
    day = shiftCalendarDay(day, 1)
  }
  return startOfWorkInstant(timezone, schedule, day)
}

export function computeRemindAt(
  preset: StatusDuration,
  now: Date,
  timezone: string,
  schedule: WorkSchedule = DEFAULT_WORK_SCHEDULE
): Date {
  switch (preset.kind) {
    case "duration":
      return new Date(now.getTime() + preset.minutes * 60_000)
    case "calendar":
      if (preset.calendar === "tomorrow-start") return tomorrowStart(now, timezone, schedule)
      if (preset.calendar === "next-working-day-start") return nextWorkingDayStart(now, timezone, schedule)
      return nextWeekStart(now, timezone, schedule)
  }
}
