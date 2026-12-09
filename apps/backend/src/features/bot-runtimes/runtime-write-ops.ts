import type {
  AgentStepType,
  BotRuntimeKind,
  BotRuntimeManifest,
  BotRuntimeStatus,
  InvocationControlState,
  StepFramePhase,
} from "@threahq/types"
import type { BotRuntimeInstance } from "./repository"
import type { RuntimeE2eKeyRegistration } from "./runtime-e2e-key-repository"

export interface BotRuntimeWriteOps {
  applyPresence(params: ApplyPresenceParams): Promise<BotRuntimeInstance>
  touchPresence(params: TouchPresenceParams): Promise<void>
  renewClaim(params: RenewClaimParams): Promise<RenewClaimResult>
  recordSteps(params: RecordStepsParams): Promise<RecordStepsResult>
  recordSealedSteps(params: RecordSealedStepsParams): Promise<RecordSealedStepsResult>
}

export interface ApplyPresenceParams {
  workspaceId: string
  botId: string
  runtimeKind: BotRuntimeKind
  instanceId: string
  runtimeSessionId?: string
  displayName?: string | null
  status: BotRuntimeStatus
  acceptingInvocations: boolean
  capabilities?: Record<string, unknown>
  manifest?: BotRuntimeManifest | null
  statusText?: string | null
  publicKey?: string | null
  publicKeyId?: string | null
  e2eKeys?: RuntimeE2eKeyRegistration[]
}

export interface TouchPresenceParams {
  workspaceId: string
  botId: string
  runtimeKind: BotRuntimeKind
  instanceId: string
  runtimeSessionId?: string
  status: BotRuntimeStatus
  acceptingInvocations: boolean
  statusText?: string | null
}

export interface RenewClaimParams {
  workspaceId: string
  botId: string
  invocationId: string
  instanceId: string
  claimToken: string
  claimTtlSeconds: number
  knownSourceRevision?: number
  restartRequiredRevision?: number
}

export type RenewClaimResult = InvocationControlState & { invocationId: string }

export interface RecordStepFrame {
  stepType: AgentStepType
  content: string
  clientStepId?: string
  phase?: StepFramePhase
  durationMs?: number
}

export interface RecordStepsParams {
  workspaceId: string
  botId: string
  invocationId: string
  instanceId: string
  claimToken: string
  steps: RecordStepFrame[]
  statusText?: string | null
}

export interface RecordStepResult {
  stepId: string
  stepNumber: number
}

export interface RecordStepsResult {
  invocationId: string
  sessionId: string
  steps: RecordStepResult[]
}

export interface RecordSealedStepFrame {
  stepId: string
  stepType: AgentStepType
  messageId?: string
  ciphertext: string
  envelope: { v: number; keyGeneration: number; iv: string; aad: string }
  durationMs?: number
}

export interface RecordSealedStepsParams {
  workspaceId: string
  botId: string
  invocationId: string
  callbackToken: string
  steps: RecordSealedStepFrame[]
}

export interface RecordSealedStepsResult {
  invocationId: string
  sessionId: string
  steps: RecordStepResult[]
}
