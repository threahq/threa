import { isWithinWorkingHours, type WorkSchedule } from "@threahq/types"
import { isValidIanaTimezone } from "@threahq/backend-common"

export function isOutsideWorkingHours(params: {
  userSchedule: WorkSchedule | null
  workspaceSchedule: WorkSchedule
  deviceTimezone: string | null
  preferenceTimezone: string
  now: Date
}): boolean | null {
  const timezone = [params.deviceTimezone, params.preferenceTimezone].find(
    (zone): zone is string => !!zone && isValidIanaTimezone(zone)
  )
  if (!timezone) return null
  return !isWithinWorkingHours(params.userSchedule ?? params.workspaceSchedule, params.now, timezone)
}
