import type { AgentOutcomeKind, AgentOutcomeSummary } from "@threahq/types"
import { DELEGATION_STATUS_LABEL, DELEGATION_TERMINAL, delegationStatusPillClass } from "@/lib/delegation-display"
import { FOLLOW_UP_STATUS_LABEL, FOLLOW_UP_TERMINAL, followUpStatusPillClass } from "@/lib/follow-up-display"
import {
  resolveSubagentCardState,
  subagentFailureLabel,
  subagentStatePillClass,
  SUBAGENT_STATE_LABEL,
  SUBAGENT_TERMINAL,
} from "@/lib/subagent-display"

export interface OutcomeItem {
  id: string
  kind: AgentOutcomeKind
  streamId: string
  title: string
  statusLabel: string
  statusPillClass: string
  isSettled: boolean
  occursAt: string
  scheduledFor: string | null
  claimedByLabel: string | null
  statusNote: string | null
  createdAt: string
  statusChangedAt: string
  anchorPath: string | null
  canCancel: boolean
  canRequeue: boolean
  canMarkDone: boolean
}

export const OUTCOME_KIND_LABEL: Record<AgentOutcomeKind, string> = {
  follow_up: "Follow-up",
  delegation: "Delegation",
  subagent: "Subagent",
}

export const OUTCOME_KIND_PLURAL: Record<AgentOutcomeKind, string> = {
  follow_up: "Follow-ups",
  delegation: "Delegations",
  subagent: "Subagents",
}

export function outcomeAnchorPath(workspaceId: string, outcome: AgentOutcomeSummary): string | null {
  if (!outcome.anchorEventId) return null
  return `/w/${workspaceId}/s/${outcome.streamId}?m=${outcome.anchorEventId}`
}

function statusFace(outcome: AgentOutcomeSummary): { label: string; pillClass: string; settled: boolean } {
  switch (outcome.kind) {
    case "follow_up":
      return {
        label: FOLLOW_UP_STATUS_LABEL[outcome.status],
        pillClass: followUpStatusPillClass(outcome.status),
        settled: FOLLOW_UP_TERMINAL.has(outcome.status),
      }
    case "delegation":
      return {
        label: DELEGATION_STATUS_LABEL[outcome.status],
        pillClass: delegationStatusPillClass(outcome.status),
        settled: DELEGATION_TERMINAL.has(outcome.status),
      }
    case "subagent": {
      const state = resolveSubagentCardState({
        status: outcome.status,
        hasLiveSession: false,
        lastAgentMessageAt: outcome.lastAgentMessageAt,
      })
      return {
        label: SUBAGENT_STATE_LABEL[state],
        pillClass: subagentStatePillClass(state),
        settled: SUBAGENT_TERMINAL.has(outcome.status),
      }
    }
  }
}

export function toOutcomeItem(workspaceId: string, outcome: AgentOutcomeSummary): OutcomeItem {
  const face = statusFace(outcome)

  return {
    id: outcome.id,
    kind: outcome.kind,
    streamId: outcome.streamId,
    title: outcome.title,
    statusLabel: face.label,
    statusPillClass: face.pillClass,
    isSettled: face.settled,
    occursAt: outcome.occursAt,
    scheduledFor: outcome.scheduledFor,
    claimedByLabel: outcome.claimedByLabel,
    statusNote: outcome.kind === "subagent" ? subagentFailureLabel(outcome.statusNote) : outcome.statusNote,
    createdAt: outcome.createdAt,
    statusChangedAt: outcome.statusChangedAt,
    anchorPath: outcomeAnchorPath(workspaceId, outcome),
    canCancel: outcome.kind !== "subagent" && !face.settled,
    canRequeue: outcome.kind === "delegation" && outcome.status === "expired",
    canMarkDone: outcome.kind === "delegation" && !face.settled,
  }
}

export function toOutcomeItems(workspaceId: string, outcomes: AgentOutcomeSummary[]): OutcomeItem[] {
  return outcomes.map((outcome) => toOutcomeItem(workspaceId, outcome))
}
