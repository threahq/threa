import {
  SUBAGENT_FAILURE_REASONS,
  SUBAGENT_TERMINAL_STATUSES,
  SubagentStatuses,
  type SubagentCreatedEventPayload,
  type SubagentFailureReason,
  type SubagentStatus,
  type ThreadSummary,
} from "@threahq/types"

export type SubagentCardState = "working" | "starting" | "waiting" | "completed" | "failed" | "cancelled" | "expired"

export const SUBAGENT_TERMINAL: ReadonlySet<SubagentStatus> = new Set(SUBAGENT_TERMINAL_STATUSES)

export const SUBAGENT_STATE_LABEL: Record<SubagentCardState, string> = {
  working: "Working",
  starting: "Working",
  waiting: "Waiting for you",
  completed: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
  expired: "Expired",
}

export function subagentStateAnimates(state: SubagentCardState): boolean {
  return state === "working"
}

export function subagentStatePillClass(state: SubagentCardState): string {
  switch (state) {
    case "waiting":
      return "bg-primary/15 text-primary"
    case "completed":
      return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
    case "failed":
      return "bg-red-500/15 text-red-600 dark:text-red-400"
    case "working":
    case "starting":
    case "cancelled":
    case "expired":
      return "bg-muted text-muted-foreground"
  }
}

const SUBAGENT_FAILURE_REASON_LABEL: Record<SubagentFailureReason, string> = {
  turn_failed: "the turn failed",
  session_orphaned: "the session was lost",
  kickoff_failed: "it never started",
}

export function subagentFailureLabel(statusNote: string | null | undefined): string | null {
  if (!statusNote) return null
  const reason = SUBAGENT_FAILURE_REASONS.find((code) => code === statusNote)
  return reason ? SUBAGENT_FAILURE_REASON_LABEL[reason] : null
}

export interface SubagentCardStateInput {
  status: SubagentStatus
  hasLiveSession: boolean
  lastAgentMessageAt?: string | null
  threadSummary?: ThreadSummary
}

export function resolveSubagentCardState(input: SubagentCardStateInput): SubagentCardState {
  if (input.status !== SubagentStatuses.ACTIVE) return input.status
  if (input.hasLiveSession) return "working"

  const agentMs = input.lastAgentMessageAt ? Date.parse(input.lastAgentMessageAt) : NaN
  if (Number.isNaN(agentMs)) return "starting"

  const replyMs = input.threadSummary ? Date.parse(input.threadSummary.lastReplyAt) : NaN
  if (Number.isNaN(replyMs) || agentMs >= replyMs) return "waiting"
  return input.threadSummary!.latestReply.actorType === "user" ? "starting" : "waiting"
}

export interface SubagentThreadRun {
  subagentId: string
  model: string
  personaId: string
  startedAt: string
  endedAt: string | null
}

export function resolveSubagentThreadRun(input: {
  card: { createdAt: string; payload: SubagentCreatedEventPayload }
  orderedPatches: ReadonlyArray<{ at: string; status: SubagentStatus }>
  fallback?: { status: SubagentStatus; statusChangedAt: string } | null
}): SubagentThreadRun {
  const latest = input.orderedPatches[input.orderedPatches.length - 1]
  const status = latest?.status ?? input.fallback?.status
  const settledAt = latest?.at ?? input.fallback?.statusChangedAt ?? null
  return {
    subagentId: input.card.payload.subagentId,
    model: input.card.payload.model,
    personaId: input.card.payload.personaId,
    startedAt: input.card.createdAt,
    endedAt: status && SUBAGENT_TERMINAL.has(status) ? settledAt : null,
  }
}

export function isSubagentAuthoredMessage(
  run: SubagentThreadRun,
  message: { actorId: string | null; actorType: string | null; createdAt: string }
): boolean {
  if (message.actorType !== "persona" || message.actorId !== run.personaId) return false
  const at = Date.parse(message.createdAt)
  if (Number.isNaN(at)) return false
  if (at < Date.parse(run.startedAt)) return false
  return run.endedAt === null || at <= Date.parse(run.endedAt)
}
