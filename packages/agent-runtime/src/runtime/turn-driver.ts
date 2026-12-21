import type { LanguageModel, ModelMessage } from "ai"
import type { AuthorType, BotInvocationCapability, BotInvocationTrigger, SourceItem } from "@threahq/types"
import type { CostContext } from "../ai/ai"
import {
  AgentRuntime,
  type AgentRuntimeAI,
  type AgentRuntimeConfig,
  type AgentRuntimeResult,
  type NewMessageAwareness,
} from "./agent-runtime"
import type { AgentObserver } from "./agent-observer"
import type { AgentTool } from "./agent-tool"
import type { ToolGuardian } from "./tool-guardian"
import { composeOutputValidator } from "./output-guard"

export const TurnDeliveries = {
  PLAINTEXT: "plaintext",
  SEALED: "sealed",
  EXTERNAL: "external",
} as const

export type TurnDelivery = (typeof TurnDeliveries)[keyof typeof TurnDeliveries]

export interface TurnCommit {
  content: string
  sources: SourceItem[]
}

export interface TurnCommitReceipt {
  messageId: string
  operation?: "created" | "edited"
}

export interface DeclaredUnsupported {
  readonly unsupported: true
  readonly reason: string
}

export function declaredUnsupported(reason: string): DeclaredUnsupported {
  return { unsupported: true, reason }
}

export function isDeclaredUnsupported(value: unknown): value is DeclaredUnsupported {
  return typeof value === "object" && value !== null && (value as { unsupported?: unknown }).unsupported === true
}

export interface TurnSink {
  commitMessage: (commit: TurnCommit) => Promise<TurnCommitReceipt>
  repairMessageContent?: (content: string) => Promise<string>
  observers?: AgentObserver[]
  newMessages?: NewMessageAwareness | DeclaredUnsupported
  shouldAbort?: () => Promise<string | null>
  toolSignalProvider?: (toolCallId: string, toolName: string) => AbortSignal | undefined
  runAbortSignal?: AbortSignal
}

export interface TurnRequest {
  delivery: TurnDelivery
  model: LanguageModel
  modelString: string
  systemPrompt: string
  volatileSystemPrompt?: string
  messages: ModelMessage[]
  replayedMessageCount?: number
  tools: AgentTool[]
  maxTokens?: number | null
  temperature?: number | null
  maxIterations?: number
  initialContext?: AgentRuntimeConfig["initialContext"]
  telemetry: AgentRuntimeConfig["telemetry"]
  costContext: CostContext
  allowNoMessageOutput?: boolean
  validateFinalResponse?: AgentRuntimeConfig["validateFinalResponse"]
  toolGuardian?: ToolGuardian
  openingCalls?: AgentRuntimeConfig["openingCalls"]
}

export type TurnResult = AgentRuntimeResult

export interface BaseTurnDriver {
  readonly delivery: TurnDelivery
}

export interface SynchronousTurnDriver extends BaseTurnDriver {
  runTurn(request: TurnRequest, sink: TurnSink): Promise<TurnResult>
}

export type TurnDriver = SynchronousTurnDriver

export type TurnTrigger = BotInvocationTrigger

export type DispatchedTurnRequest = Pick<TurnRequest, "delivery" | "messages">

export interface ExternalHistoryMessage {
  messageId: string
  role: "user" | "assistant"
  authorId: string
  authorType: AuthorType
  authorDisplayName?: string
  contentMarkdown: string
  createdAt: string
}

export interface ExternalContextHandle {
  kind: "inline"
  messages: ExternalHistoryMessage[]
}

export interface TurnDispatchBinding {
  workspaceId: string
  actorId: string
  rootStreamId: string
  activeStreamId: string
  responseStreamId: string
  sourceMessageId: string
  authorUserId: string
  trigger: TurnTrigger
  requiredCapability: BotInvocationCapability
  mentionedActorSlugs?: string[]
  targetInstanceId?: string | null
  targetRuntimeSessionId?: string | null
  contextHandle?: ExternalContextHandle
  metadata?: Record<string, unknown>
}

export interface TurnDispatchReceipt {
  invocationId: string
  status: "dispatched" | "deduplicated"
}

export type TurnSinkResolution = {
  readonly [Edge in Exclude<keyof Required<TurnSink>, "repairMessageContent">]:
    | { readonly realizedBy: string }
    | DeclaredUnsupported
}

export interface DispatchedTurnDriver extends BaseTurnDriver {
  readonly sinkResolution: TurnSinkResolution
  dispatchTurn(request: DispatchedTurnRequest, binding: TurnDispatchBinding): Promise<TurnDispatchReceipt>
}

export type AnyTurnDriver = SynchronousTurnDriver | DispatchedTurnDriver

function runTurnOnAgentRuntime(ai: AgentRuntimeAI, request: TurnRequest, sink: TurnSink): Promise<TurnResult> {
  const runtime = new AgentRuntime({
    ai,
    model: request.model,
    modelString: request.modelString,
    systemPrompt: request.systemPrompt,
    volatileSystemPrompt: request.volatileSystemPrompt,
    messages: request.messages,
    replayedMessageCount: request.replayedMessageCount,
    tools: request.tools,
    maxTokens: request.maxTokens,
    temperature: request.temperature,
    maxIterations: request.maxIterations,
    initialContext: request.initialContext,
    telemetry: request.telemetry,
    costContext: request.costContext,
    allowNoMessageOutput: request.allowNoMessageOutput,
    validateFinalResponse: composeOutputValidator(
      request.tools.map((t) => t.name),
      request.validateFinalResponse
    ),
    sendMessage: sink.commitMessage,
    repairMessageContent: sink.repairMessageContent,
    observers: sink.observers,
    newMessages: isDeclaredUnsupported(sink.newMessages) ? undefined : sink.newMessages,
    shouldAbort: sink.shouldAbort,
    toolSignalProvider: sink.toolSignalProvider,
    runAbortSignal: sink.runAbortSignal,
    toolGuardian: request.toolGuardian,
    openingCalls: request.openingCalls,
  })
  return runtime.run()
}

export class InProcessTurnDriver implements TurnDriver {
  readonly delivery: TurnDelivery = TurnDeliveries.PLAINTEXT

  constructor(private readonly deps: { ai: AgentRuntimeAI }) {}

  async runTurn(request: TurnRequest, sink: TurnSink): Promise<TurnResult> {
    if (request.delivery !== this.delivery) {
      throw new Error(`InProcessTurnDriver serves "${this.delivery}" turns; got "${request.delivery}"`)
    }
    return runTurnOnAgentRuntime(this.deps.ai, request, sink)
  }
}

export class EnclaveTurnDriver implements TurnDriver {
  readonly delivery: TurnDelivery = TurnDeliveries.SEALED

  constructor(private readonly deps: { ai: AgentRuntimeAI }) {}

  async runTurn(request: TurnRequest, sink: TurnSink): Promise<TurnResult> {
    if (request.delivery !== this.delivery) {
      throw new Error(`EnclaveTurnDriver serves "${this.delivery}" turns; got "${request.delivery}"`)
    }
    return runTurnOnAgentRuntime(this.deps.ai, request, sink)
  }
}
