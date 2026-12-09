export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

export const WEEKDAYS: readonly Weekday[] = [0, 1, 2, 3, 4, 5, 6]

export const WEEKDAYS_MONDAY_FIRST: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 0]

export interface ShiftInterval {
  start: string
  end: string
}

export interface WorkSchedule {
  days: Record<Weekday, ShiftInterval[]>
}

function nineToFive(): ShiftInterval[] {
  return [{ start: "09:00", end: "17:00" }]
}

export const DEFAULT_WORK_SCHEDULE: WorkSchedule = {
  days: {
    0: [],
    1: nineToFive(),
    2: nineToFive(),
    3: nineToFive(),
    4: nineToFive(),
    5: nineToFive(),
    6: [],
  },
}

const HHMM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/

export function parseHHMM(value: string): number | null {
  const match = HHMM_PATTERN.exec(value)
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

export function minutesToHHMM(minutes: number): string {
  const clamped = ((minutes % 1440) + 1440) % 1440
  const h = Math.floor(clamped / 60)
  const m = clamped % 60
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`
}

export function getDayShifts(schedule: WorkSchedule, weekday: Weekday): ShiftInterval[] {
  return schedule.days[weekday] ?? []
}

export function isWorkingDay(schedule: WorkSchedule, weekday: Weekday): boolean {
  return getDayShifts(schedule, weekday).length > 0
}

export function workingDays(schedule: WorkSchedule): Weekday[] {
  return WEEKDAYS.filter((d) => isWorkingDay(schedule, d))
}

export function startOfWorkMinutes(schedule: WorkSchedule, weekday: Weekday): number | null {
  const starts = getDayShifts(schedule, weekday)
    .map((s) => parseHHMM(s.start))
    .filter((m): m is number => m !== null)
  return starts.length === 0 ? null : Math.min(...starts)
}

export function typicalStartMinutes(schedule: WorkSchedule): number {
  const firstDay = firstWorkingWeekday(schedule)
  if (firstDay === null) return 9 * 60
  return startOfWorkMinutes(schedule, firstDay) ?? 9 * 60
}

export function startOfWorkForDay(schedule: WorkSchedule, weekday: Weekday): number {
  return startOfWorkMinutes(schedule, weekday) ?? typicalStartMinutes(schedule)
}

export function firstWorkingWeekday(schedule: WorkSchedule): Weekday | null {
  const working = new Set(workingDays(schedule))
  if (working.size === 0) return null
  if (working.size === 7) return 1

  let best: Weekday | null = null
  let bestGap = -1
  for (const day of WEEKDAYS_MONDAY_FIRST) {
    if (!working.has(day)) continue
    let gap = 0
    for (let step = 1; step <= 7; step++) {
      const prev = ((((day - step) % 7) + 7) % 7) as Weekday
      if (working.has(prev)) break
      gap++
    }
    if (gap > bestGap) {
      bestGap = gap
      best = day
    }
  }
  return best
}

const WEEKDAY_BY_SHORT_NAME: Record<string, Weekday> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

export function isWithinWorkingHours(schedule: WorkSchedule, at: Date, timeZone: string): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? ""
  const weekday = WEEKDAY_BY_SHORT_NAME[part("weekday")]
  if (weekday === undefined) return false
  const minutes = Number(part("hour")) * 60 + Number(part("minute"))
  return getDayShifts(schedule, weekday).some((shift) => {
    const start = parseHHMM(shift.start)
    const end = parseHHMM(shift.end)
    return start !== null && end !== null && minutes >= start && minutes < end
  })
}
