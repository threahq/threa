import type {
  AgentSessionFailureKind,
  AgentSessionStatus,
  AgentStepType,
  AuthoredByKind,
  ToolVerificationStatus,
} from "./constants"
import type { AgentToolEffect } from "./tool-effects"
import type { AISpendDenialReason } from "./api"
import type { StreamEvent } from "./domain"

export const TRACE_SOURCE_TYPES = ["web", "workspace", "workspace_message", "workspace_memo", "github"] as const
export type TraceSourceType = (typeof TRACE_SOURCE_TYPES)[number]

export interface TraceSource {
  type: TraceSourceType
  title: string
  url?: string
  domain?: string
  snippet?: string
  memoId?: string
  streamId?: string
  streamName?: string
  messageId?: string
  authorName?: string
  timestamp?: string
  authoredByKind?: AuthoredByKind
}

export interface TurnDigestStepContent {
  findings: string
  toolsCalled: string[]
  sources: TraceSource[]
  sourceStreamIds: string[]
  audienceBrowses?: boolean
}

export type AgentSessionRerunCause = "invoking_message_edited" | "referenced_message_edited"

export interface AgentSessionRerunContext {
  cause: AgentSessionRerunCause
  editedMessageId: string
  editedMessageRevision?: number | null
  editedMessageBefore?: string | null
  editedMessageAfter?: string | null
}

export interface AgentSessionStep {
  id: string
  sessionId: string
  stepNumber: number
  stepType: AgentStepType
  content?: string
  contentCiphertext?: string
  contentEnvelope?: unknown
  sources?: TraceSource[]
  messageId?: string
  duration?: number
  tokensUsed?: number
  verification?: { status: ToolVerificationStatus; reason?: string }
  effects?: AgentToolEffect[]
  startedAt: string
  completedAt?: string
}

export interface AgentSession {
  id: string
  streamId: string
  personaId: string
  triggerMessageId: string | null
  triggerMessageRevision?: number | null
  supersedesSessionId?: string | null
  rerunContext?: AgentSessionRerunContext | null
  status: AgentSessionStatus
  currentStepType?: AgentStepType
  sentMessageIds: string[]
  createdAt: string
  completedAt?: string
}

export interface AgentSessionWithSteps {
  session: AgentSession
  steps: AgentSessionStep[]
  persona: {
    id: string
    name: string
    avatarUrl: string | null
    avatarEmoji?: string | null
  }
  relatedSessions: AgentSession[]
}

export interface AgentActivityUpdate {
  sessionId: string
  personaName: string
  stepType: AgentStepType | null
}

export interface AgentSessionProgressPayload {
  workspaceId: string
  streamId: string
  sessionId: string
  triggerMessageId: string | null
  personaName: string
  stepCount: number
  messageCount: number
  currentStepType: AgentStepType
  threadStreamId?: string
  parentMessageId?: string
}

export interface AgentSessionStartedPayload {
  sessionId: string
  personaId: string
  personaName: string
  triggerMessageId: string | null
  rerunContext?: AgentSessionRerunContext | null
  stepCount?: number
  messageCount?: number
  currentStepType?: AgentStepType | null
  startedAt: string
}

export interface AgentSessionCompletedPayload {
  sessionId: string
  stepCount: number
  messageCount: number
  duration: number
  effects?: AgentToolEffect[]
  completedAt: string
}

export interface AgentSessionFailedPayload {
  sessionId: string
  stepCount: number
  error: string
  spendDenial?: AISpendDenialReason
  failureKind?: AgentSessionFailureKind
  traceId: string
  effects?: AgentToolEffect[]
  failedAt: string
}

export interface AgentSessionInterruptedPayload {
  sessionId: string
  stepCount: number
  attempt: number
  maxAttempts: number
  error: string
  effects?: AgentToolEffect[]
  interruptedAt: string
}

export interface AgentSessionDeletedPayload {
  sessionId: string
  deletedAt: string
}

export interface StepStartedPayload {
  sessionId: string
  step: AgentSessionStep
}

export interface StepProgressPayload {
  sessionId: string
  stepId: string
  content?: string
}

export interface StepCompletedPayload {
  sessionId: string
  step: AgentSessionStep
}

export interface StepVerificationPayload {
  sessionId: string
  stepId: string
  verification: { status: ToolVerificationStatus; reason?: string }
}

export interface SessionTerminalPayload {
  workspaceId: string
  streamId: string
  event: StreamEvent & { payload: Pick<AgentSessionCompletedPayload | AgentSessionFailedPayload, "sessionId"> }
}

export interface AgentSessionSubstepPayload {
  workspaceId: string
  streamId: string
  sessionId: string
  triggerMessageId: string | null
  stepType: AgentStepType
  substep?: string
  ciphertext?: string
  envelope?: unknown
  updatedAt: string
}

export interface AgentActivityStartedPayload {
  sessionId: string
  triggerMessageId: string | null
  personaName: string
  threadStreamId: string
  parentMessageId?: string
}

export interface AgentActivityEndedPayload {
  sessionId: string
  triggerMessageId: string | null
}
