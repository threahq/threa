import type { ActiveAgentSession, AgentStepType } from "@threahq/types"

export interface RunningSessionRow {
  sessionId: string
  streamId: string
  rootStreamId: string
  parentAnchorId: string | null
  triggerMessageId: string | null
  personaId: string
  startedAt: Date
  currentStepType: AgentStepType | null
}

export function projectActiveAgentSessions(
  runningSessions: RunningSessionRow[],
  accessibleRootIds: ReadonlySet<string>,
  agentNameById: ReadonlyMap<string, string>
): ActiveAgentSession[] {
  return runningSessions
    .filter((session) => accessibleRootIds.has(session.rootStreamId))
    .map((session) => ({
      sessionId: session.sessionId,
      streamId: session.streamId,
      rootStreamId: session.rootStreamId,
      parentAnchorId: session.parentAnchorId,
      triggerMessageId: session.triggerMessageId,
      personaName: agentNameById.get(session.personaId) ?? "Agent",
      startedAt: session.startedAt.toISOString(),
      currentStepType: session.currentStepType,
    }))
}
