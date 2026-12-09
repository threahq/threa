import { toast } from "sonner"
import { resolveNotificationPause, type ActiveNotificationPause } from "@threahq/types"
import { useCurrentWorkspaceUser, usePauseNotifications, useResumeNotifications } from "@/hooks"
import { useEffectiveWorkSchedule } from "@/hooks/use-work-schedule"
import { deviceTimezone, parseLocalDateTime } from "@/lib/dates"
import { type NotificationPauseOption, statusDurationToExpiry } from "@/lib/status"

export interface NotificationPauseControls {
  active: ActiveNotificationPause | null
  statusOnly: boolean
  busy: boolean
  pauseFor: (option: NotificationPauseOption) => void
  pauseUntilDate: (date: Date) => boolean
  pauseUntilLocal: (date: string, time: string) => boolean
  resume: () => void
}

export function useNotificationPauseControls(workspaceId: string, onDone?: () => void): NotificationPauseControls {
  const currentUser = useCurrentWorkspaceUser(workspaceId)
  const schedule = useEffectiveWorkSchedule(workspaceId)
  const pause = usePauseNotifications(workspaceId)
  const resume = useResumeNotifications(workspaceId)

  const active = currentUser ? resolveNotificationPause(currentUser, new Date()) : null
  const statusOnly = active?.source === "status"
  const busy = pause.isPending || resume.isPending
  const timezone = deviceTimezone()

  const pauseUntil = async (until: string | null) => {
    try {
      await pause.mutateAsync(until)
      onDone?.()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to pause notifications")
    }
  }

  const pauseFor = (option: NotificationPauseOption) => {
    void pauseUntil(option.duration ? statusDurationToExpiry(option.duration, timezone, schedule) : null)
  }

  const pauseUntilDate = (date: Date): boolean => {
    if (Number.isNaN(date.getTime()) || date.getTime() <= Date.now()) {
      toast.error("Pick a time in the future")
      return false
    }
    void pauseUntil(date.toISOString())
    return true
  }

  const pauseUntilLocal = (date: string, time: string): boolean => {
    const when = parseLocalDateTime(date, time)
    return when ? pauseUntilDate(when) : pauseUntilDate(new Date(Number.NaN))
  }

  const handleResume = async () => {
    try {
      await resume.mutateAsync()
      onDone?.()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to resume notifications")
    }
  }

  return { active, statusOnly, busy, pauseFor, pauseUntilDate, pauseUntilLocal, resume: handleResume }
}
