import { type WorkSchedule, DEFAULT_WORK_SCHEDULE } from "@threahq/types"
import { usePreferencesOptional } from "@/contexts"
import { resolveWorkSchedule } from "@/lib/work-schedule"
import { useWorkspaceSettings } from "@/stores/workspace-store"

/**
 * The working schedule that should drive schedule-aware presets for the current
 * viewer: their personal override (IDB-backed, offline-safe) layered over the
 * workspace default. Falls back to Mon–Fri 09:00 when neither is available.
 */
export function useEffectiveWorkSchedule(workspaceId: string): WorkSchedule {
  const userSchedule = usePreferencesOptional()?.preferences?.workSchedule ?? null
  const workspaceDefault = useWorkspaceDefaultWorkSchedule(workspaceId)
  return resolveWorkSchedule(userSchedule, workspaceDefault)
}

/**
 * The workspace-wide default working schedule. Falls back to Mon–Fri 09:00 when
 * absent. Used by settings surfaces that need the default independently of any
 * personal override.
 */
export function useWorkspaceDefaultWorkSchedule(workspaceId: string): WorkSchedule {
  return useWorkspaceSettings(workspaceId)?.defaultWorkSchedule ?? DEFAULT_WORK_SCHEDULE
}
