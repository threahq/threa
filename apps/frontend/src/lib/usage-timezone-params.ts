export const USAGE_ZONE_PARAM = "zone"

export const USAGE_TIMEZONE_MODES = ["device", "workspace"] as const

export type UsageTimezoneMode = (typeof USAGE_TIMEZONE_MODES)[number]

export const DEFAULT_USAGE_TIMEZONE_MODE: UsageTimezoneMode = "device"

export function parseUsageTimezoneMode(raw: string | null): UsageTimezoneMode {
  return USAGE_TIMEZONE_MODES.includes(raw as UsageTimezoneMode)
    ? (raw as UsageTimezoneMode)
    : DEFAULT_USAGE_TIMEZONE_MODE
}

export function writeUsageTimezoneMode(params: URLSearchParams, mode: UsageTimezoneMode): URLSearchParams {
  const next = new URLSearchParams(params)
  if (mode === DEFAULT_USAGE_TIMEZONE_MODE) next.delete(USAGE_ZONE_PARAM)
  else next.set(USAGE_ZONE_PARAM, mode)
  return next
}
