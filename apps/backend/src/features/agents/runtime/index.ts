// Re-export the shared agent runtime from @threahq/agent-runtime so existing
// backend imports (`../runtime`, `../../runtime`) keep working.
export {
  defineAgentTool,
  type AgentTool,
  type AgentToolResult,
  type NewMessageInfo,
  type AgentRuntimeConfig,
  runGeneralResearch,
  type GeneralResearchResult,
} from "@threahq/agent-runtime"

// Backend-only sink: stays here because it writes to PostgreSQL via the
// session trace emitter. The event → step state machine is the shared
// TraceProjector above.
export { createSessionTraceProjector } from "./session-trace-sink"
