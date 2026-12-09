import { type WorkSchedule, DEFAULT_WORK_SCHEDULE } from "@threahq/types"
import { useCachedWorkspaceBootstrap } from "@/hooks/use-workspaces"
import { usePreferencesOptional } from "@/contexts"
import { resolveWorkSchedule } from "@/lib/work-schedule"

export function useEffectiveWorkSchedule(workspaceId: string): WorkSchedule {
  const userSchedule = usePreferencesOptional()?.preferences?.workSchedule ?? null
  const workspaceDefault = useWorkspaceDefaultWorkSchedule(workspaceId)
  return resolveWorkSchedule(userSchedule, workspaceDefault)
}

export function useWorkspaceDefaultWorkSchedule(workspaceId: string): WorkSchedule {
  const data = useCachedWorkspaceBootstrap(
    workspaceId,
    (bootstrap) => bootstrap.workspaceSettings?.defaultWorkSchedule ?? null
  )
  return data ?? DEFAULT_WORK_SCHEDULE
}
