import { type WorkSchedule, DEFAULT_WORK_SCHEDULE } from "@threahq/types"

export function resolveWorkSchedule(
  userSchedule: WorkSchedule | null | undefined,
  workspaceDefault: WorkSchedule | null | undefined
): WorkSchedule {
  return userSchedule ?? workspaceDefault ?? DEFAULT_WORK_SCHEDULE
}
