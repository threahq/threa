export type StatusDuration =
  | { kind: "duration"; minutes: number }
  | { kind: "calendar"; calendar: "tomorrow-start" | "next-week-start" | "next-working-day-start" }

export interface StatusPreset {
  id: string
  emoji: string | null
  text: string | null
  defaultDuration: StatusDuration | null
  pausesNotifications?: boolean
}

export function presetPausesNotifications(preset: Pick<StatusPreset, "pausesNotifications">): boolean {
  return preset.pausesNotifications === true
}

export interface ActiveStatus {
  emoji: string | null
  text: string | null
  expiresAt: string | null
}

export interface UserStatusFields {
  statusEmoji: string | null
  statusText: string | null
  statusExpiresAt: string | null
}

export interface UserNotificationPauseFields {
  statusPausesNotifications: boolean
  notificationsPausedUntil: string | null
  notificationsPausedIndefinitely: boolean
}

export type NotificationPauseSource = "status" | "manual" | "both"

export interface ActiveNotificationPause {
  until: string | null
  source: NotificationPauseSource
}

function laterInstantOrIndefinite(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return null
  return new Date(a).getTime() >= new Date(b).getTime() ? a : b
}

export function resolveNotificationPause(
  fields: UserStatusFields & UserNotificationPauseFields,
  now: Date = new Date()
): ActiveNotificationPause | null {
  const status = resolveActiveStatus(fields, now)
  const statusPauses = status !== null && fields.statusPausesNotifications
  const statusUntil = statusPauses ? status!.expiresAt : null

  const manualActive =
    fields.notificationsPausedIndefinitely ||
    (fields.notificationsPausedUntil !== null && new Date(fields.notificationsPausedUntil).getTime() > now.getTime())
  const manualUntil = !fields.notificationsPausedIndefinitely && manualActive ? fields.notificationsPausedUntil : null

  if (!statusPauses && !manualActive) return null
  if (statusPauses && manualActive) {
    return { until: laterInstantOrIndefinite(statusUntil, manualUntil), source: "both" }
  }
  if (statusPauses) return { until: statusUntil, source: "status" }
  return { until: manualUntil, source: "manual" }
}

export function isStatusContentful(value: { emoji: string | null; text: string | null }): boolean {
  return Boolean((value.emoji && value.emoji.length > 0) || (value.text && value.text.trim().length > 0))
}

export function resolveActiveStatus(fields: UserStatusFields, now: Date = new Date()): ActiveStatus | null {
  if (!isStatusContentful({ emoji: fields.statusEmoji, text: fields.statusText })) return null
  if (fields.statusExpiresAt && new Date(fields.statusExpiresAt).getTime() <= now.getTime()) return null
  return {
    emoji: fields.statusEmoji,
    text: fields.statusText,
    expiresAt: fields.statusExpiresAt,
  }
}

export const SYSTEM_DEFAULT_STATUSES: StatusPreset[] = [
  { id: "focus", emoji: "dart", text: "Focus mode", defaultDuration: { kind: "duration", minutes: 60 } },
  { id: "out-and-about", emoji: "walking", text: "Out and about", defaultDuration: { kind: "duration", minutes: 240 } },
  {
    id: "out-of-office",
    emoji: "palm_tree",
    text: "Out of office",
    defaultDuration: { kind: "calendar", calendar: "tomorrow-start" },
  },
  {
    id: "sick",
    emoji: "face_with_thermometer",
    text: "Sick",
    defaultDuration: { kind: "calendar", calendar: "next-working-day-start" },
  },
  { id: "do-not-disturb", emoji: "no_bell", text: "Do not disturb", defaultDuration: null, pausesNotifications: true },
  { id: "vab", emoji: "teddy_bear", text: "VAB", defaultDuration: null },
]

export const STATUS_TEXT_MAX_LENGTH = 100
export const MAX_STATUS_PRESETS = 25
