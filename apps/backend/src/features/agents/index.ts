export { createAgentSessionHandlers } from "./session-handlers"
export { createAgentSessionViewService } from "./session-view-service"

export { PersonaAgent } from "./persona-agent"
export type { PersonaAgentDeps, PersonaAgentInput } from "./persona-agent"

export { resolveTurnPurpose } from "./turn-purpose"

export { loadModelOffer } from "./turn-model"

export { createSessionTraceProjector } from "./runtime"

export { buildAgentContext, withCompanionSession, buildAgentMessageContent } from "./companion"

export { TraceEmitter } from "./trace-emitter"

export { parentActivityTarget, emitAgentActivityStarted, emitAgentActivityEnded } from "./activity-indicator"
export type { ParentActivityTarget } from "./activity-indicator"

export { SessionAbortRegistry } from "./session-abort-registry"

export { AgentSessionMetricsCollector } from "./session-metrics"

export { CompanionHandler } from "./companion-outbox-handler"

export { MentionInvokeHandler } from "./mention-invoke-outbox-handler"

export { AgentMessageMutationHandler } from "./message-mutation-outbox-handler"

export { ContextBagPrecomputeHandler, createContextBagPrecomputeWorker } from "./context-bag-precompute-handler"

export {
  ContextBagRepository,
  resolveBagForStream,
  createContextBagHandlers,
  fetchStreamBag,
  assertRefAccess,
  contextBagSchema,
} from "./context-bag"

export { createPersonaAgentWorker } from "./persona-agent-worker"

export { AgentFollowUpService } from "./follow-up-service"
export { createAgentFollowUpHandlers } from "./follow-up-handlers"

export { createAgentFollowUpFireWorker } from "./follow-up-worker"
export { AgentFollowUpRepository } from "./follow-up-repository"

export { EpisodeSummaryService } from "./episode-summary-service"

export { createEpisodeSummarizeWorker } from "./episode-summary-worker"
export { ReflectiveCaptureService } from "./reflective-capture-service"

export { createReflectiveCaptureWorker } from "./reflective-capture-worker"

export {
  ORPHAN_SESSION_STALE_THRESHOLD_SECONDS,
  createOrphanSessionCleanup,
  failSessionWithLifecycle,
  failSessionWithLifecycleInTransaction,
} from "./orphan-session-cleanup"

export { PersonaRepository } from "./persona-repository"
export type { Persona } from "./persona-repository"
export { assertAssignablePersona } from "./persona-guards"
export { resolveDefaultPersona } from "./resolve-default-persona"
export { ARIADNE_AGENT_ID, getBuiltInAgentConfig, isE2eCapablePersona } from "./built-in-agents"

export { PersonaConfigService } from "./persona-config-service"

export { createPersonaConfigHandlers } from "./persona-config-handlers"

export { hashCallbackToken } from "./callback-token"
export {
  assertSessionRunning,
  assertSessionRunningOrCompleted,
  assertSessionRunningOrFailed,
  assertSessionRunningOrCompletedOrFailed,
  verifyCallbackToken,
  assertReplyKeyGeneration,
} from "./sealed-session-guards"

export { AgentSessionRepository } from "./session-repository"
export type { AgentSession, AgentSessionStep } from "./session-repository"

export { StreamPersonaParticipantRepository } from "./stream-persona-participant-repository"

export { ConversationSummaryRepository } from "./conversation-summary-repository"

export { ConversationSummaryService } from "./conversation-summary-service"

// Actor name resolution (users + personas) — shared across companion,
// researcher, and context-bag thread resolution.
export { resolveActorNames } from "./actor-names"

export { buildStreamContext } from "./context-builder"

// Per-turn hydration policy (window budget + digest carry; the `Hydrate` seam)
export {
  resolveContextWindowPolicy,
  CONTEXT_WINDOW_CANDIDATE_CEILING,
  DEFAULT_CONTEXT_WINDOW_CHARS,
} from "./context-window-policy"

// Enclave system-prompt assembly (shared builder + reduced toolset) so the
// enclave runs Ariadne on the same prompt as the main app.
export { buildEnclaveSystemPrompt } from "./enclave-system-prompt"

export { WorkspaceAgent, PeopleResolver, StubPeopleResolver } from "./researcher"

export { computeAgentAccessSpec, memoAudienceForSpec } from "./researcher"
export type { AgentAccessSpec } from "./researcher"

export { GeneralResearcher } from "./general-researcher"

// Config (exported for static-config-resolver)
export { COMPANION_MODEL_ID, COMPANION_TEMPERATURE } from "./companion/config"
export { COMPANION_SUMMARY_MODEL_ID, COMPANION_SUMMARY_TEMPERATURE } from "./companion/config"
export { EPISODE_SUMMARY_MODEL_ID, EPISODE_SUMMARY_TEMPERATURE, EPISODE_SUMMARY_MAX_TOKENS } from "./companion/config"
export { TONE_PRESET_FRAGMENTS, BREVITY_PRESET_FRAGMENTS } from "./companion/config"
export { VIEWPORT_WINDOW_PAD } from "./context-bag/config"

export {
  WORKSPACE_AGENT_MODEL_ID,
  WORKSPACE_AGENT_TEMPERATURE,
  WORKSPACE_AGENT_MAX_RESULTS_PER_SEARCH,
} from "./researcher/config"
export { GENERAL_RESEARCH_TEMPERATURE, GENERAL_RESEARCH_MAX_ITERATIONS } from "./general-researcher"

export { findThreadAnchorContext, serializeThreadAnchorCard } from "./thread-anchor-context"
export { ToolGuardianService } from "./guardian/service"

export {
  TOOL_GUARDIAN_MODEL_ID,
  TOOL_GUARDIAN_DECISIONS_MODEL_ID,
  TOOL_GUARDIAN_TEMPERATURE,
  TOOL_GUARDIAN_SYSTEM_PROMPT,
} from "./guardian/config"
export { InjectionScreen } from "./injection-screen"
export { WebSearchJudge } from "./web-search-judge"
