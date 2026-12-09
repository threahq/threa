import { AGENT_SESSION_EVENT_TYPES, type AgentSessionEventType, type AgentSessionStartedPayload } from "@threahq/types"
import type { StreamEvent } from "@threahq/types"

export function isAgentSessionEvent(event: Pick<StreamEvent, "eventType">): boolean {
  return AGENT_SESSION_EVENT_TYPES.includes(event.eventType as AgentSessionEventType)
}

export function getSessionId(event: Pick<StreamEvent, "eventType" | "payload">): string | null {
  if (!isAgentSessionEvent(event)) return null
  return (event.payload as { sessionId?: string })?.sessionId ?? null
}

export function getTriggerMessageId(event: Pick<StreamEvent, "eventType" | "payload">): string | null {
  if (event.eventType !== "agent_session:started") return null
  return (event.payload as AgentSessionStartedPayload).triggerMessageId ?? null
}

export function getSessionSlotKey(sessionId: string, triggerMessageId: string | null): string {
  return triggerMessageId ? `trigger:${triggerMessageId}` : `session:${sessionId}`
}
