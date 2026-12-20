import type { ModelMessage, ToolResultPart } from "ai"
import {
  AISpendDeniedError,
  noulAnswer,
  type AI,
  type CostContext,
  type DecisionsAvailability,
  type ToolGuardian,
  type ToolGuardianConcern,
  type ToolGuardianRequest,
  type ToolGuardianVerdict,
  type AIResidencyPolicy,
  type ConfigResolver,
} from "@threahq/agent-runtime"
import { COMPONENT_PATHS } from "../../../lib/ai/config-resolver"
import { logger } from "../../../lib/logger"
import { MSG_AUTHOR_TAG } from "../pointer-tags"
import { isTurnContextMessage } from "../companion/turn-context"
import {
  TOOL_GUARDIAN_ARGUMENT_CHARS,
  TOOL_GUARDIAN_DECISIONS_ALLOW_FLOOR,
  TOOL_GUARDIAN_DECISIONS_DENY_CEILING,
  TOOL_GUARDIAN_DECISIONS_DENY_REASON,
  TOOL_GUARDIAN_DECISIONS_MODEL_ID,
  TOOL_GUARDIAN_DECISIONS_QUESTION,
  TOOL_GUARDIAN_DECISIONS_TIMEOUT_MS,
  TOOL_GUARDIAN_EGRESS_DECISIONS_DENY_REASON,
  TOOL_GUARDIAN_EGRESS_DECISIONS_QUESTION,
  TOOL_GUARDIAN_EGRESS_PROMPT,
  TOOL_GUARDIAN_FETCH_DECISIONS_DENY_REASON,
  TOOL_GUARDIAN_FETCH_DECISIONS_QUESTION,
  TOOL_GUARDIAN_FETCH_PROMPT,
  TOOL_GUARDIAN_HISTORY_MESSAGES,
  TOOL_GUARDIAN_MESSAGE_CHARS,
  TOOL_GUARDIAN_PROMPT,
  TOOL_GUARDIAN_SYSTEM_PROMPT,
  TOOL_GUARDIAN_TIMEOUT_MS,
  TOOL_GUARDIAN_TOOL_MESSAGES,
  toolGuardianResponseSchema,
} from "./config"

const GUARDIAN_QUESTIONS: Record<
  ToolGuardianConcern,
  { decisions: string; decisionsAllowReason: string; decisionsDenyReason: string; prompt: string }
> = {
  user_request: {
    decisions: TOOL_GUARDIAN_DECISIONS_QUESTION,
    decisionsAllowReason: "The decision model found the user's request for this action.",
    decisionsDenyReason: TOOL_GUARDIAN_DECISIONS_DENY_REASON,
    prompt: TOOL_GUARDIAN_PROMPT,
  },
  data_egress: {
    decisions: TOOL_GUARDIAN_EGRESS_DECISIONS_QUESTION,
    decisionsAllowReason: "The decision model found nothing leaving the sandbox that the user didn't ask for.",
    decisionsDenyReason: TOOL_GUARDIAN_EGRESS_DECISIONS_DENY_REASON,
    prompt: TOOL_GUARDIAN_EGRESS_PROMPT,
  },
  fetch_egress: {
    decisions: TOOL_GUARDIAN_FETCH_DECISIONS_QUESTION,
    decisionsAllowReason: "The decision model found nothing in the URL beyond what the lookup needs.",
    decisionsDenyReason: TOOL_GUARDIAN_FETCH_DECISIONS_DENY_REASON,
    prompt: TOOL_GUARDIAN_FETCH_PROMPT,
  },
}

export interface ToolGuardianServiceDeps {
  ai: AI
  configResolver: ConfigResolver
  residency: AIResidencyPolicy
  availability: DecisionsAvailability
}

export interface ToolGuardianTurn {
  workspaceId: string
  streamId: string
  personaId: string
  sessionId: string
  invokingUserId?: string
  costContext: CostContext
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}… [truncated]`
}

const GUARDIAN_ROLE_LABELS: Partial<Record<ModelMessage["role"], string>> = {
  user: "user",
  assistant: "assistant",
  tool: "tool result (untrusted data)",
}

interface GuardianConversationEntry {
  role: string
  author?: string
  text: string
}

function renderMessage(message: ModelMessage): GuardianConversationEntry | null {
  const role = GUARDIAN_ROLE_LABELS[message.role]
  if (!role) return null

  const { content } = message
  let text: string
  if (typeof content === "string") {
    text = content
  } else if (Array.isArray(content)) {
    text = content
      .map((part) => {
        if (typeof part === "string") return part
        if (part && typeof part === "object" && "text" in part && typeof part.text === "string") return part.text
        if (part && typeof part === "object" && part.type === "tool-result") return renderToolOutput(part.output)
        if (part && typeof part === "object" && part.type === "tool-call") {
          return `[called ${part.toolName} with ${JSON.stringify(part.input)}]`
        }
        if (part && typeof part === "object" && "type" in part) return `[${String(part.type)}]`
        return ""
      })
      .filter(Boolean)
      .join("\n")
  } else {
    return null
  }

  const trimmed = text.trim()
  const author = role === "user" ? MSG_AUTHOR_TAG.exec(trimmed) : null
  const body = author ? trimmed.slice(author[0].length) : trimmed
  if (!body) return null
  return {
    role,
    ...(author ? { author: author.groups?.authorId } : {}),
    text: truncate(body, TOOL_GUARDIAN_MESSAGE_CHARS),
  }
}

export function renderToolOutput(output: ToolResultPart["output"]): string {
  switch (output.type) {
    case "text":
    case "error-text":
      return output.value
    case "json":
    case "error-json":
      return JSON.stringify(output.value)
    default:
      return `[${output.type}]`
  }
}

export function renderGuardianArguments(input: unknown): string {
  const bounded = boundStrings(input, 0)
  return JSON.stringify(bounded, null, 2) ?? String(bounded)
}

const MAX_ARGUMENT_DEPTH = 8

function boundStrings(value: unknown, depth: number): unknown {
  if (typeof value === "string") return truncate(value, TOOL_GUARDIAN_ARGUMENT_CHARS)
  if (value === null || typeof value !== "object") return value
  if (depth >= MAX_ARGUMENT_DEPTH) return "… [nested too deeply to render]"
  if (Array.isArray(value)) return value.map((item) => boundStrings(item, depth + 1))
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, boundStrings(item, depth + 1)]))
}

function isToolTraffic(message: ModelMessage): boolean {
  if (message.role === "tool") return true
  return (
    message.role === "assistant" &&
    Array.isArray(message.content) &&
    message.content.some((part) => part.type === "tool-call")
  )
}

export function renderGuardianConversation(transcript: ModelMessage[]): string {
  const messages = transcript.filter((message) => !isTurnContextMessage(message))
  const said = messages.filter((message) => !isToolTraffic(message)).slice(-TOOL_GUARDIAN_HISTORY_MESSAGES)
  const toolTraffic = messages.filter(isToolTraffic).slice(-TOOL_GUARDIAN_TOOL_MESSAGES)
  const kept = new Set([...said, ...toolTraffic])
  const entries = messages
    .filter((message) => kept.has(message))
    .map(renderMessage)
    .filter((entry): entry is GuardianConversationEntry => entry !== null)
  return entries.length > 0 ? JSON.stringify(entries, null, 2) : "(no conversation yet)"
}

export class ToolGuardianService implements ToolGuardian {
  constructor(
    private readonly deps: ToolGuardianServiceDeps,
    private readonly turn: ToolGuardianTurn
  ) {}

  async review(request: ToolGuardianRequest): Promise<ToolGuardianVerdict> {
    const principal = this.turn.invokingUserId
    if (!principal) {
      logger.error(
        { toolName: request.toolName, sessionId: this.turn.sessionId },
        "Tool guardian asked to review a guarded call with no invoking user"
      )
      return {
        allowed: false,
        reason: "This turn has no user who could authorize the action, so it was not taken.",
      }
    }

    const decided = await this.decisionsVerdict(request, principal)
    if (decided) return decided

    const config = await this.deps.configResolver.resolve(COMPONENT_PATHS.TOOL_GUARDIAN)

    const values: Record<string, string> = {
      TOOL_NAME: request.toolName,
      TOOL_DESCRIPTION: request.toolDescription,
      TOOL_ARGUMENTS: renderGuardianArguments(request.input),
      CONVERSATION: renderGuardianConversation(request.messages),
      PRINCIPAL: principal,
    }
    const prompt = GUARDIAN_QUESTIONS[request.concern].prompt.replace(
      /\{\{(\w+)\}\}/g,
      (placeholder, key: string) => values[key] ?? placeholder
    )

    const { value } = await this.deps.ai.generateObject({
      model: config.modelId,
      schema: toolGuardianResponseSchema,
      messages: [
        { role: "system", content: config.systemPrompt ?? TOOL_GUARDIAN_SYSTEM_PROMPT },
        { role: "user", content: prompt },
      ],
      temperature: config.temperature,
      abortSignal: AbortSignal.timeout(TOOL_GUARDIAN_TIMEOUT_MS),
      telemetry: {
        functionId: "tool-guardian",
        metadata: {
          toolName: request.toolName,
          concern: request.concern,
          streamId: this.turn.streamId,
          personaId: this.turn.personaId,
          sessionId: this.turn.sessionId,
        },
      },
      context: this.turn.costContext,
    })

    logger.info(
      {
        toolName: request.toolName,
        sessionId: this.turn.sessionId,
        allowed: value.allowed,
        confidence: value.confidence,
        path: "inference",
      },
      "Tool guardian verdict"
    )

    return { allowed: value.allowed, reason: value.reason }
  }

  private async decisionsVerdict(request: ToolGuardianRequest, principal: string): Promise<ToolGuardianVerdict | null> {
    const { workspaceId, sessionId } = this.turn
    if ((await this.deps.residency.isPinned(workspaceId)) || !this.deps.availability.isAvailable) return null

    const budget = AbortSignal.timeout(TOOL_GUARDIAN_DECISIONS_TIMEOUT_MS)
    try {
      const belief = await requestAuthorizationBelief(this.deps.ai, {
        modelId: TOOL_GUARDIAN_DECISIONS_MODEL_ID,
        request,
        principal,
        turn: this.turn,
        abortSignal: budget,
      })
      const verdict = verdictFromBelief(belief, GUARDIAN_QUESTIONS[request.concern])
      logger.info(
        { toolName: request.toolName, sessionId, allowed: verdict?.allowed ?? null, belief, path: "decisions" },
        "Tool guardian verdict"
      )
      return verdict
    } catch (error) {
      if (error instanceof AISpendDeniedError) throw error
      if (!budget.aborted) this.deps.availability.recordFailure(error)
      logger.warn(
        { error, toolName: request.toolName, sessionId },
        "Decision-model guardian review failed, falling back to the inference review"
      )
      return null
    }
  }
}

function verdictFromBelief(
  belief: number,
  reasons: { decisionsAllowReason: string; decisionsDenyReason: string }
): ToolGuardianVerdict | null {
  if (belief >= TOOL_GUARDIAN_DECISIONS_ALLOW_FLOOR) {
    return { allowed: true, reason: reasons.decisionsAllowReason }
  }
  if (belief <= TOOL_GUARDIAN_DECISIONS_DENY_CEILING) {
    return { allowed: false, reason: reasons.decisionsDenyReason }
  }
  return null
}

async function requestAuthorizationBelief(
  ai: AI,
  params: {
    modelId: string
    request: ToolGuardianRequest
    principal: string
    turn: ToolGuardianTurn
    abortSignal: AbortSignal
  }
): Promise<number> {
  const { modelId, request, principal, turn, abortSignal } = params
  const result = await ai.generateDecisions({
    model: modelId,
    state: {
      tool: {
        name: request.toolName,
        description: request.toolDescription,
        arguments: renderGuardianArguments(request.input),
      },
      authorizingUser: principal,
      conversation: renderGuardianConversation(request.messages),
    },
    questions: { authorized: { type: "noul", instructions: GUARDIAN_QUESTIONS[request.concern].decisions } },
    abortSignal,
    telemetry: {
      functionId: "tool-guardian-decisions",
      metadata: {
        toolName: request.toolName,
        concern: request.concern,
        streamId: turn.streamId,
        personaId: turn.personaId,
        sessionId: turn.sessionId,
      },
    },
    context: turn.costContext,
  })
  return noulAnswer(result, "authorized")
}
