import { FOLLOW_UP_TERMINAL_STATUSES, type FollowUpStatus } from "@threahq/types"
import type { RunState } from "@/lib/run-state"

export const FOLLOW_UP_STATUS_LABEL: Record<FollowUpStatus, string> = {
  pending: "Scheduled",
  fired: "Ran",
  cancelled: "Cancelled",
  failed: "Failed",
}

export const FOLLOW_UP_TERMINAL: ReadonlySet<FollowUpStatus> = new Set(FOLLOW_UP_TERMINAL_STATUSES)

export function followUpRunState(status: FollowUpStatus): RunState {
  switch (status) {
    case "pending":
      return "queued"
    case "fired":
      return "done"
    case "failed":
      return "failed"
    case "cancelled":
      return "stopped"
  }
}
