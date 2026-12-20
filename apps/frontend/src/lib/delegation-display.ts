import { DELEGATION_TERMINAL_STATUSES, type DelegationReopenReason, type DelegationStatus } from "@threahq/types"
import type { RunState } from "@/lib/run-state"

export const DELEGATION_STATUS_LABEL: Record<DelegationStatus, string> = {
  open: "Open",
  claimed: "Claimed",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  expired: "Claim expired",
}

export const DELEGATION_REOPEN_REASON_LABEL: Record<DelegationReopenReason, string> = {
  claim_expired: "Claim expired, open again",
  claim_released: "Claim released, open again",
  requeued: "Requeued, open",
}

export const DELEGATION_TERMINAL: ReadonlySet<DelegationStatus> = new Set(DELEGATION_TERMINAL_STATUSES)

export function delegationAvailabilityLabel(status: DelegationStatus, reason?: DelegationReopenReason): string {
  return status === "open" && reason ? DELEGATION_REOPEN_REASON_LABEL[reason] : DELEGATION_STATUS_LABEL[status]
}

export function delegationRunState(status: DelegationStatus): RunState {
  switch (status) {
    case "open":
      return "queued"
    case "expired":
      return "attention"
    case "claimed":
    case "running":
      return "running"
    case "completed":
      return "done"
    case "failed":
      return "failed"
    case "cancelled":
      return "stopped"
  }
}
