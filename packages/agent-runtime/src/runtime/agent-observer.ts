import type { AgentEvent } from "./agent-events"

export interface AgentObserver {
  handle(event: AgentEvent): Promise<void>
  cleanup?(): Promise<void>
}
