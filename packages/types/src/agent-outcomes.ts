import type { DelegationStatus, FollowUpStatus, SubagentStatus } from "./constants"

export const AGENT_OUTCOME_KINDS = ["follow_up", "delegation", "subagent"] as const
export type AgentOutcomeKind = (typeof AGENT_OUTCOME_KINDS)[number]

export const AGENT_OUTCOME_STATES = ["outstanding", "settled", "all"] as const
export type AgentOutcomeState = (typeof AGENT_OUTCOME_STATES)[number]

export const AGENT_OUTCOME_SCOPES = ["stream", "tree"] as const
export type AgentOutcomeScope = (typeof AGENT_OUTCOME_SCOPES)[number]

interface AgentOutcomeBase {
  id: string
  streamId: string
  title: string
  scheduledFor: string | null
  claimedByLabel: string | null
  statusNote: string | null
  resultMessageId: string | null
  actorType: string
  actorId: string
  createdAt: string
  statusChangedAt: string
  occursAt: string
  anchorEventId: string | null
}

export interface FollowUpOutcomeSummary extends AgentOutcomeBase {
  kind: "follow_up"
  status: FollowUpStatus
}

export interface DelegationOutcomeSummary extends AgentOutcomeBase {
  kind: "delegation"
  status: DelegationStatus
}

export interface SubagentOutcomeSummary extends AgentOutcomeBase {
  kind: "subagent"
  status: SubagentStatus
  lastAgentMessageAt: string | null
}

export type AgentOutcomeSummary = FollowUpOutcomeSummary | DelegationOutcomeSummary | SubagentOutcomeSummary

export interface ListAgentOutcomesResponse {
  items: AgentOutcomeSummary[]
  nextCursor: string | null
  outstandingCount: number | null
}
