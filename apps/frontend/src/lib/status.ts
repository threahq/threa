import {
  type ActiveNotificationPause,
  type StatusDuration,
  type StatusPreset,
  SYSTEM_DEFAULT_STATUSES,
  type WorkSchedule,
} from "@threahq/types"
import { computeRemindAt } from "@/lib/reminder-presets"
import { formatFutureTime } from "@/lib/dates"

export interface StatusDurationOption {
  id: string
  label: string
  duration: StatusDuration | null
}

export const STATUS_DURATION_OPTIONS: StatusDurationOption[] = [
  { id: "30m", label: "30 minutes", duration: { kind: "duration", minutes: 30 } },
  { id: "1h", label: "1 hour", duration: { kind: "duration", minutes: 60 } },
  { id: "4h", label: "4 hours", duration: { kind: "duration", minutes: 240 } },
  { id: "tomorrow", label: "Until tomorrow", duration: { kind: "calendar", calendar: "tomorrow-start" } },
  {
    id: "next-workday",
    label: "Until next workday",
    duration: { kind: "calendar", calendar: "next-working-day-start" },
  },
  { id: "week", label: "This week", duration: { kind: "calendar", calendar: "next-week-start" } },
  { id: "never", label: "Don't clear", duration: null },
]

export function statusDurationToExpiry(
  duration: StatusDuration | null,
  timezone: string,
  schedule: WorkSchedule,
  now: Date = new Date()
): string | null {
  if (!duration) return null
  return computeRemindAt(duration, now, timezone, schedule).toISOString()
}

export function durationsEqual(a: StatusDuration | null, b: StatusDuration | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function mergeStatusPresets(
  workspacePresets: StatusPreset[] | undefined,
  userPresets: StatusPreset[] | undefined
): StatusPreset[] {
  const base = workspacePresets && workspacePresets.length > 0 ? workspacePresets : SYSTEM_DEFAULT_STATUSES
  const seen = new Set(base.map((p) => p.id))
  const extras = (userPresets ?? []).filter((p) => !seen.has(p.id))
  return [...base, ...extras]
}

export function formatStatusClearLabel(expiresAt: string | null, now: Date = new Date()): string | null {
  if (!expiresAt) return null
  return `Clears ${formatFutureTime(new Date(expiresAt), now)}`
}

export interface NotificationPauseOption {
  id: string
  label: string
  duration: StatusDuration | null
}

export const NOTIFICATION_PAUSE_OPTIONS: NotificationPauseOption[] = [
  { id: "30m", label: "For 30 minutes", duration: { kind: "duration", minutes: 30 } },
  { id: "1h", label: "For 1 hour", duration: { kind: "duration", minutes: 60 } },
  { id: "2h", label: "For 2 hours", duration: { kind: "duration", minutes: 120 } },
  { id: "tomorrow", label: "Until tomorrow", duration: { kind: "calendar", calendar: "tomorrow-start" } },
  { id: "indefinite", label: "Until I turn it back on", duration: null },
]

export function formatNotificationPauseLabel(pause: ActiveNotificationPause, now: Date = new Date()): string {
  if (pause.until === null) return "Notifications paused"
  return `Notifications paused until ${formatFutureTime(new Date(pause.until), now)}`
}
