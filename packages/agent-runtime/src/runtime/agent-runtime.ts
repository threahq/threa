import type { LanguageModel, ModelMessage, Tool, ToolResultPart } from "ai"
import type { SourceItem, TraceSource } from "@threahq/types"
import {
  AGENT_TOOL_NAMES,
  AgentToolNames,
  PI_TOOL_TRACE_FORMAT,
  PiToolTraceSectionLabels,
  TOOL_CATEGORIES_BY_NAME,
  ToolPrivacyCategories,
  ToolVerificationStatuses,
  requiresGuardianReview,
  resolveToolEffects,
  toolMutates,
  type AgentToolName,
} from "@threahq/types"
import type { AI, CostContext, TelemetryMetadataValue } from "../ai/ai"
import { AISpendDeniedError } from "../ai/errors"
import { logger } from "../logger"
import { protectToolOutputText, untrustedMediaNote } from "./tool-trust-boundary"
import { stripEchoedPointerTag } from "./output-guard"
import { sanitizeAssistantReplay } from "./reasoning-replay"
import { MAX_MESSAGE_CHARS, truncateMessages } from "./truncation"
import { replayableTranscript } from "./turn-transcript"
import { createKeepResponseTool } from "../tools/keep-response-tool"
import { createSendMessageTool } from "../tools/send-message-tool"
import type { AgentTool } from "./agent-tool"
import { tierOfBuiltTool, toVercelToolDefs } from "./agent-tool"
import type { ToolGuardian, ToolGuardianConcern, ToolGuardianVerdict } from "./tool-guardian"
import type { AgentEvent, NewMessageInfo, TraceContextMessage } from "./agent-events"
import type { AgentObserver } from "./agent-observer"

const DEFAULT_MAX_ITERATIONS = 20
const KEEP_RESPONSE_TOOL_NAME = "keep_response"
const MAX_INVALID_DRAFTS = 3
const MAX_REPEATED_INVALID_DRAFTS = 3
const MAX_EMPTY_FINAL_DECISION_ATTEMPTS = 3

const FINAL_ITERATION_PROMPT =
  `[Last step]\n\n` +
  `No more lookups are available this turn. End the turn now with the tool that ends it, answering from what ` +
  `you already have, and say plainly what you could not find or check.`

const SIDE_CONVERSATION_GUIDANCE =
  "Check who authored the new messages and who they address — in group conversations they are often participants talking to each other, not to you."

export interface NewMessageAwareness {
  check: (streamId: string, sinceSequence: bigint, excludeAuthorId: string) => Promise<NewMessageInfo[]>
  updateSequence: (sessionId: string, sequence: bigint) => Promise<void>
  awaitAttachments: (messageIds: string[]) => Promise<void>
  streamId: string
  sessionId: string
  personaId: string
  lastProcessedSequence: bigint
}

export type AgentRuntimeAI = Pick<AI, "generateTextWithTools">

export function formatNewMessageForModel(message: NewMessageInfo): string {
  return `[msg:${message.messageId} author:${message.authorId}] [@${message.authorName}] ${message.content}`
}

export interface AgentRuntimeConfig {
  ai: AgentRuntimeAI
  model: LanguageModel
  modelString: string
  systemPrompt: string
  volatileSystemPrompt?: string
  messages: ModelMessage[]
  tools: AgentTool[]
  maxTokens?: number | null
  temperature?: number | null
  maxIterations?: number
  observers?: AgentObserver[]
  telemetry: { functionId: string; metadata?: Record<string, TelemetryMetadataValue> }
  costContext: CostContext

  sendMessage: (input: {
    content: string
    sources: SourceItem[]
  }) => Promise<{ messageId: string; operation?: "created" | "edited" }>
  repairMessageContent?: (content: string) => Promise<string>

  initialContext?: {
    messages: TraceContextMessage[]
    extras?: Record<string, unknown>
  }

  newMessages?: NewMessageAwareness

  shouldAbort?: () => Promise<string | null>

  toolSignalProvider?: (toolCallId: string, toolName: string) => AbortSignal | undefined

  toolGuardian?: ToolGuardian

  openingCalls?: Array<{ toolName: string; input: unknown }>

  runAbortSignal?: AbortSignal

  allowNoMessageOutput?: boolean

  validateFinalResponse?: (content: string) => Promise<string | null> | string | null
}

export interface AgentRuntimeResult {
  messagesSent: number
  sentMessageIds: string[]
  sentContents: string[]
  lastProcessedSequence: bigint
  sources: SourceItem[]
  noMessageReason?: string
  responseValidationFailed?: boolean
  transcript: ModelMessage[]
}

interface PendingMessage {
  content: string
  sources?: SourceItem[]
}

function extractAssistantText(result: { text: string; response: { messages: ModelMessage[] } }): string | undefined {
  if (result.text.trim()) return result.text.trim()

  const assistantMsg = result.response.messages[0]
  if (!assistantMsg || assistantMsg.role !== "assistant") return undefined

  if (typeof assistantMsg.content === "string") return assistantMsg.content.trim() || undefined
  if (Array.isArray(assistantMsg.content)) {
    const text = (assistantMsg.content as Array<{ type: string; text?: string }>)
      .filter((p) => p.type === "text" && p.text)
      .map((p) => p.text!)
      .join("")
    return text.trim() || undefined
  }
  return undefined
}

export function mergeSourceItems(existing: SourceItem[], incoming: SourceItem[]): SourceItem[] {
  if (incoming.length === 0) return existing
  const merged = [...existing]
  const seen = new Set(merged.map((s) => `${s.url}|${s.title}`))
  for (const s of incoming) {
    const key = `${s.url}|${s.title}`
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(s)
  }
  return merged
}

function buildRevisionPrompt(reason: string, pendingMessages: PendingMessage[]): string {
  const drafts = pendingMessages.map((p) => p.content).join("\n---\n")
  const multiple = pendingMessages.length > 1
  return (
    `[Final response needs revision]\n\n` +
    `${reason}\n\n` +
    `Your proposed response${multiple ? "s were" : " was"}:\n"${drafts}"\n\n` +
    `Please provide ${multiple ? "revised final responses" : "a revised final response"} and call send_message again` +
    `${multiple ? ` for every part — all ${pendingMessages.length} drafts above were discarded, so resend each one.` : "."}`
  )
}

function denialResult(toolName: string, reason: string): Record<string, unknown> {
  return {
    status: "refused",
    tool: toolName,
    reason,
    whatToDoNext:
      "This call was not run, and nothing is waiting on it: no approval is pending anywhere. " +
      "Keep working: you may use other tools, and other calls of this tool that avoid the reason above. " +
      "Do not repeat this call, or the same action written another way, unless the reason says the approval check could not complete; then you may try it once more. " +
      "If you still need this step, tell the user exactly what this call would have done, with the specific values, and why it was refused, and ask whether to go ahead. If they say yes, you may make the call after their answer; it will be checked again against what they said.",
  }
}

const DENIED_TRACE_ARGUMENTS_MAX_CHARS = 8000

function deniedTraceContent(reason: string, input: unknown): string {
  const args = JSON.stringify(input, null, 2) ?? String(input)
  const body =
    args.length > DENIED_TRACE_ARGUMENTS_MAX_CHARS ? `${args.slice(0, DENIED_TRACE_ARGUMENTS_MAX_CHARS)}\n…` : args
  return JSON.stringify({
    format: PI_TOOL_TRACE_FORMAT,
    headline: `Not taken. ${reason}`,
    sections: [{ label: PiToolTraceSectionLabels.ARGUMENTS, body, lang: "json" }],
  })
}

const MAX_PARALLEL_READS = 4

interface ToolCallOutcome {
  resultPart: ToolResultPart
  extraMessage?: ModelMessage
  sources?: SourceItem[]
  systemContext?: string
}

function readsOnly(toolName: string): boolean {
  if (!(AGENT_TOOL_NAMES as readonly string[]).includes(toolName)) return false
  const categories: readonly string[] = TOOL_CATEGORIES_BY_NAME[toolName as AgentToolName]
  return !toolMutates(toolName) && !categories.includes(ToolPrivacyCategories.MESSAGING)
}

function makeToolResult(tc: { toolCallId: string; toolName: string }, value: string): ToolResultPart {
  return {
    type: "tool-result",
    toolCallId: tc.toolCallId,
    toolName: tc.toolName,
    output: { type: "text", value },
  }
}

const OPENING_CALLS_HEADER = /^\[[\w-]+ ran before your first step\]\n/

export function isOpeningCallsPrompt(message: ModelMessage): boolean {
  return message.role === "user" && typeof message.content === "string" && OPENING_CALLS_HEADER.test(message.content)
}

function openingCallsPrompt(parts: ToolResultPart[]): string {
  return parts
    .map(
      (part) => `[${part.toolName} ran before your first step]\n${part.output.type === "text" ? part.output.value : ""}`
    )
    .join("\n\n")
}

export class AgentRuntime {
  private readonly maxIterations: number
  private readonly observers: AgentObserver[]
  private readonly toolMap: Map<string, AgentTool>
  private readonly toolDefs: Record<string, Tool<any, any>>
  private readonly terminalToolDefs: Record<string, Tool<any, any>>

  constructor(private readonly config: AgentRuntimeConfig) {
    this.maxIterations = config.maxIterations ?? DEFAULT_MAX_ITERATIONS
    this.observers = config.observers ?? []
    this.toolMap = new Map(config.tools.map((t) => [t.name, t]))
    this.toolDefs = this.buildToolDefs()
    this.terminalToolDefs = Object.fromEntries(
      Object.entries(this.toolDefs).filter(
        ([name]) => name === AgentToolNames.SEND_MESSAGE || name === KEEP_RESPONSE_TOOL_NAME
      )
    )

    if (!config.toolGuardian) {
      const guarded = config.tools
        .filter((tool) => tool.config.guardianConcern || requiresGuardianReview(tierOfBuiltTool(tool)))
        .map((t) => t.name)
      if (guarded.length > 0) {
        throw new Error(
          `AgentRuntime was built with guarded tools (${guarded.join(", ")}) but no toolGuardian. ` +
            `Either supply one or don't offer these tools on this surface.`
        )
      }
    }
  }

  private buildToolDefs(): Record<string, Tool<any, any>> {
    const defs = toVercelToolDefs(this.config.tools)
    defs[AgentToolNames.SEND_MESSAGE] = createSendMessageTool()
    if (this.config.allowNoMessageOutput) {
      defs[KEEP_RESPONSE_TOOL_NAME] = createKeepResponseTool()
    }
    return defs
  }

  async run(): Promise<AgentRuntimeResult> {
    const nm = this.config.newMessages

    const inputSummary = this.extractInputSummary()
    await this.emit({ type: "session:start", sessionId: nm?.sessionId ?? "", inputSummary })

    if (this.config.initialContext) {
      const { messages, extras } = this.config.initialContext
      await this.emit({ type: "context:received", messages, ...(extras !== undefined ? { extras } : {}) })
    }

    try {
      const result = await this.loop()
      await this.emit({
        type: "session:end",
        messagesSent: result.messagesSent,
        sourceCount: result.sources.length,
        lastContent: result.sentContents.at(-1),
      })
      return result
    } catch (error) {
      await this.emit({ type: "session:error", error: String(error) })
      throw error
    } finally {
      for (const observer of this.observers) {
        try {
          await observer.cleanup?.()
        } catch (err) {
          logger.warn({ err }, "Observer cleanup failed")
        }
      }
    }
  }

  private async loop(): Promise<AgentRuntimeResult> {
    const { ai, model, systemPrompt } = this.config
    const nm = this.config.newMessages

    const conversation: ModelMessage[] = [...this.config.messages]
    const sent = { ids: [] as string[], contents: [] as string[] }
    let messagesSent = 0
    let sources: SourceItem[] = []
    let retrievedContext: string | null = null
    const addedContext = new Map<string, string>()
    let lastAssistantText: string | undefined
    let lastContentStep: string | null = null
    let hasTextReconsidered = false
    let lastProcessedSequence = nm?.lastProcessedSequence ?? BigInt(0)
    let keptResponseReason: string | null = null
    let invalidDraftCount = 0
    let repeatedInvalidDraftCount = 0
    let lastInvalidDraft: string | null = null
    let emptyFinalDecisionAttempts = 0
    let stoppedByUser = false
    let validationFailureTerminal = false
    let invalidDraftTerminal = false

    const registerInvalidDraft = (draft: string): boolean => {
      invalidDraftCount += 1
      if (lastInvalidDraft === draft) {
        repeatedInvalidDraftCount += 1
      } else {
        lastInvalidDraft = draft
        repeatedInvalidDraftCount = 1
      }

      if (this.config.allowNoMessageOutput) {
        if (repeatedInvalidDraftCount < MAX_REPEATED_INVALID_DRAFTS) return false
        keptResponseReason =
          "Kept the previous response because revised drafts repeatedly failed validation after context updates."
        validationFailureTerminal = true
        return true
      }

      if (invalidDraftCount < MAX_INVALID_DRAFTS) return false
      invalidDraftTerminal = true
      return true
    }

    if (this.config.openingCalls?.length && !this.config.runAbortSignal?.aborted) {
      const opened = await this.executeToolCalls(
        this.config.openingCalls.map((call, index) => ({ ...call, toolCallId: `opening_${index}` })),
        sources,
        retrievedContext,
        conversation
      )
      sources = opened.sources
      retrievedContext = opened.retrievedContext
      this.pushRuntimePrompt(conversation, openingCallsPrompt(opened.resultParts))
      conversation.push(...opened.extraMessages)
    }

    let iterationsRun = 0
    for (let iteration = 0; iteration < this.maxIterations; iteration++) {
      iterationsRun = iteration + 1
      const abortReason = await this.config.shouldAbort?.()
      if (abortReason) {
        throw new Error(`Agent session aborted: ${abortReason}`)
      }

      if (this.config.runAbortSignal?.aborted) {
        stoppedByUser = true
        break
      }

      const isFinalIteration = iteration === this.maxIterations - 1
      if (isFinalIteration) this.pushRuntimePrompt(conversation, FINAL_ITERATION_PROMPT)

      const volatileSystemPrompt = [this.config.volatileSystemPrompt, retrievedContext].filter(Boolean).join("\n\n")
      const preparedConversation = this.prepareConversationForModel(conversation)
      const truncatedMessages = truncateMessages(preparedConversation, MAX_MESSAGE_CHARS)

      const startTime = Date.now()
      let result: Awaited<ReturnType<typeof ai.generateTextWithTools>>
      try {
        result = await ai.generateTextWithTools({
          model,
          modelString: this.config.modelString,
          system: systemPrompt,
          volatileSystem: volatileSystemPrompt || undefined,
          messages: truncatedMessages,
          tools: isFinalIteration ? this.terminalToolDefs : this.toolDefs,
          maxTokens: this.config.maxTokens ?? undefined,
          temperature: this.config.temperature ?? undefined,
          telemetry: this.config.telemetry,
          context: this.config.costContext,
          abortSignal: this.config.runAbortSignal,
          maxRetries: 1,
          cachePrefix: true,
        })
      } catch (err) {
        if (this.config.runAbortSignal?.aborted) {
          stoppedByUser = true
          break
        }
        throw err
      }
      const durationMs = Date.now() - startTime

      if (result.text.trim() || result.toolCalls.length > 0) {
        const thinkingContent = result.text.trim()
          ? stripEchoedPointerTag(result.text)
          : JSON.stringify({ toolPlan: result.toolCalls.map((tc: { toolName: string }) => tc.toolName) })
        await this.emit({ type: "thinking", content: thinkingContent, durationMs })
      }

      if (result.text.trim()) {
        lastContentStep = result.text.trim()
      }

      const assistantMsg = result.response.messages[0]
      if (assistantMsg) conversation.push(sanitizeAssistantReplay(assistantMsg))

      if (result.toolCalls.length === 0) {
        const currentText = extractAssistantText(result)
        if (currentText) {
          lastAssistantText = currentText
          emptyFinalDecisionAttempts = 0
        }

        if (nm) {
          const newMessages = await nm.check(nm.streamId, lastProcessedSequence, nm.personaId)
          if (newMessages.length > 0) {
            const maxSeq = await this.injectNewMessages(newMessages, lastProcessedSequence, nm, conversation)
            lastProcessedSequence = maxSeq

            if (!hasTextReconsidered && lastAssistantText) {
              hasTextReconsidered = true
              this.pushRuntimePrompt(
                conversation,
                `[New messages arrived while you were composing]\n\n` +
                  `Your draft below was NOT sent — no one has seen it:\n"${lastAssistantText}"\n\n` +
                  `The request you were originally responding to is still unanswered. ${SIDE_CONVERSATION_GUIDANCE} ` +
                  `Send your final response now: it must still answer the original request, revised only if the new messages ` +
                  `genuinely change or answer it. Do not reply to the new messages instead of the original request.`
              )
              continue
            }
          }
        }

        if (lastAssistantText) {
          const validationError = this.config.validateFinalResponse
            ? await this.config.validateFinalResponse(lastAssistantText)
            : null
          if (validationError) {
            if (registerInvalidDraft(lastAssistantText)) break

            this.pushRuntimePrompt(
              conversation,
              `[Final response needs revision]\n\n` +
                `${validationError}\n\n` +
                `Your proposed response was:\n"${lastAssistantText}"\n\n` +
                `Please provide a revised final response now.`
            )
            continue
          }

          repeatedInvalidDraftCount = 0
          lastInvalidDraft = null
          const committed = await this.commitMessage({ content: lastAssistantText, sources }, sent)
          messagesSent += committed
        }
        if (!lastAssistantText && this.config.allowNoMessageOutput) {
          emptyFinalDecisionAttempts += 1
          if (emptyFinalDecisionAttempts >= MAX_EMPTY_FINAL_DECISION_ATTEMPTS) {
            keptResponseReason =
              "Kept the previous response because the rerun produced no actionable output after repeated attempts."
            break
          }

          this.pushRuntimePrompt(
            conversation,
            `[Final decision required]\n\n` +
              `You must choose one final action now.\n` +
              `- If previous responses remain correct, call keep_response with a specific reason tied to the edited message.\n` +
              `- If changes are needed, call send_message with the revised response.\n` +
              `Do not return an empty response.`
          )
          continue
        }
        break
      }

      const execResult = await this.executeToolCalls(
        result.toolCalls.map((tc: { toolCallId: string; toolName: string; input: unknown }) => ({
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          input: tc.input,
        })),
        sources,
        retrievedContext,
        conversation
      )
      sources = execResult.sources
      retrievedContext = execResult.retrievedContext
      for (const [toolCallId, context] of execResult.addedContext) addedContext.set(toolCallId, context)

      if (execResult.resultParts.length > 0) {
        conversation.push({ role: "tool", content: execResult.resultParts })
      }
      conversation.push(...execResult.extraMessages)

      if (nm) {
        const newMessages = await nm.check(nm.streamId, lastProcessedSequence, nm.personaId)

        if (execResult.pendingMessages.length > 0) {
          if (newMessages.length === 0) {
            const invalidPending = await this.findInvalidPendingMessage(execResult.pendingMessages)
            if (invalidPending) {
              if (registerInvalidDraft(invalidPending.content)) break

              this.pushRuntimePrompt(
                conversation,
                buildRevisionPrompt(invalidPending.reason, execResult.pendingMessages)
              )
              continue
            }

            for (const pending of execResult.pendingMessages) {
              const committed = await this.commitMessage(
                { content: pending.content, sources: pending.sources ?? [] },
                sent
              )
              messagesSent += committed
            }
            break
          } else {
            const maxSeq = await this.injectNewMessages(newMessages, lastProcessedSequence, nm, conversation)
            lastProcessedSequence = maxSeq

            const pendingContents = execResult.pendingMessages.map((p) => p.content).join("\n---\n")
            await this.emit({
              type: "reconsidering",
              draft: pendingContents,
              newMessages,
            })

            this.pushRuntimePrompt(
              conversation,
              `[New messages arrived before your response was committed]\n\n` +
                `Your draft${execResult.pendingMessages.length > 1 ? "s below were" : " below was"} NOT sent — no one has seen ${execResult.pendingMessages.length > 1 ? "them" : "it"}:\n"${pendingContents}"\n\n` +
                `The request you were originally responding to is still unanswered. ${SIDE_CONVERSATION_GUIDANCE} ` +
                `Call send_message with your final response now: it must still answer the original request. Keep the draft if it ` +
                `still holds; revise only if the new messages genuinely change or answer the original request. Do not reply to ` +
                `the new messages instead of the original request.`
            )
          }
        } else if (execResult.keepResponseReason) {
          if (newMessages.length === 0) {
            keptResponseReason = execResult.keepResponseReason
            break
          }

          const maxSeq = await this.injectNewMessages(newMessages, lastProcessedSequence, nm, conversation)
          lastProcessedSequence = maxSeq

          await this.emit({
            type: "reconsidering",
            draft: `[No change decision]\nReason: ${execResult.keepResponseReason}`,
            newMessages,
          })

          this.pushRuntimePrompt(
            conversation,
            `[New messages arrived after you decided to keep the existing response]\n\n` +
              `Your keep-response reason was:\n"${execResult.keepResponseReason}"\n\n` +
              `${SIDE_CONVERSATION_GUIDANCE} If the previous response is still correct, call keep_response again with an updated reason. ` +
              `If the new messages genuinely change what your response should say, call send_message with the updated response.`
          )
        } else if (newMessages.length > 0) {
          const maxSeq = await this.injectNewMessages(newMessages, lastProcessedSequence, nm, conversation)
          lastProcessedSequence = maxSeq
        }
      } else {
        if (execResult.pendingMessages.length > 0) {
          const invalidPending = await this.findInvalidPendingMessage(execResult.pendingMessages)
          if (invalidPending) {
            if (registerInvalidDraft(invalidPending.content)) break

            this.pushRuntimePrompt(conversation, buildRevisionPrompt(invalidPending.reason, execResult.pendingMessages))
            continue
          }

          for (const pending of execResult.pendingMessages) {
            const committed = await this.commitMessage(
              { content: pending.content, sources: pending.sources ?? [] },
              sent
            )
            messagesSent += committed
          }
          break
        }

        if (execResult.keepResponseReason) {
          keptResponseReason = execResult.keepResponseReason
          break
        }
      }
    }

    if (sent.ids.length === 0 && lastContentStep && !stoppedByUser && !invalidDraftTerminal) {
      const validationError = this.config.validateFinalResponse
        ? await this.config.validateFinalResponse(lastContentStep)
        : null
      if (!validationError) {
        const committed = await this.commitMessage({ content: lastContentStep, sources }, sent)
        messagesSent += committed
        keptResponseReason = null
      }
    }

    if (sent.ids.length === 0) {
      if (this.config.allowNoMessageOutput || stoppedByUser) {
        const noMessageReason = stoppedByUser
          ? "Stopped by the user before a response was composed."
          : (keptResponseReason ??
            "The existing response still fit the updated context, so no message changes were made.")

        await this.emit({
          type: "response:kept",
          reason: noMessageReason,
        })

        logger.info(
          { sessionId: nm?.sessionId, streamId: nm?.streamId, iterations: iterationsRun },
          "Agent run completed without sending a message"
        )
        return {
          messagesSent,
          sentMessageIds: sent.ids,
          sentContents: sent.contents,
          lastProcessedSequence,
          sources,
          noMessageReason,
          responseValidationFailed: validationFailureTerminal,
          transcript: replayableTranscript(conversation.slice(this.config.messages.length), addedContext),
        }
      }

      logger.error(
        { sessionId: nm?.sessionId, streamId: nm?.streamId, iterations: iterationsRun },
        invalidDraftTerminal
          ? "Agent loop stopped after repeated invalid final drafts without sending a message"
          : "Agent loop exhausted iterations without sending a message"
      )
      throw new Error(
        invalidDraftTerminal
          ? "Agent loop stopped after repeated invalid final drafts without sending a message"
          : "Agent loop completed without sending a message"
      )
    }

    return {
      messagesSent,
      sentMessageIds: sent.ids,
      sentContents: sent.contents,
      lastProcessedSequence,
      sources,
      transcript: replayableTranscript(conversation.slice(this.config.messages.length), addedContext),
    }
  }

  private async reviewGuardedCall(
    agentTool: AgentTool,
    tc: { toolCallId: string; toolName: string; input: unknown },
    concern: ToolGuardianConcern | Error,
    conversation: ModelMessage[]
  ): Promise<ToolGuardianVerdict> {
    const startedAt = Date.now()

    await this.emit({
      type: "tool:verification",
      toolCallId: tc.toolCallId,
      toolName: tc.toolName,
      status: ToolVerificationStatuses.PENDING,
      reason: "",
      durationMs: 0,
    })

    let verdict: ToolGuardianVerdict
    try {
      if (concern instanceof Error) throw concern
      if (!this.config.toolGuardian) {
        throw new Error("no toolGuardian configured")
      }
      verdict = await this.config.toolGuardian.review({
        concern,
        toolName: tc.toolName,
        toolDescription: agentTool.config.description,
        input: tc.input,
        messages: conversation,
      })
    } catch (error) {
      verdict = {
        allowed: false,
        reason: `The approval check could not complete (${error instanceof Error ? error.message : String(error)}), so this action was not taken.`,
      }
    }
    const durationMs = Date.now() - startedAt

    await this.emit({
      type: "tool:verification",
      toolCallId: tc.toolCallId,
      toolName: tc.toolName,
      status: verdict.allowed ? ToolVerificationStatuses.APPROVED : ToolVerificationStatuses.DENIED,
      reason: verdict.reason,
      durationMs,
    })

    if (!verdict.allowed) {
      await this.emit({
        type: "tool:complete",
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        input: tc.input,
        output: verdict.reason,
        durationMs,
        trace: {
          stepType: agentTool.config.trace.stepType,
          content: deniedTraceContent(verdict.reason, tc.input),
        },
      })
    }

    return verdict
  }

  private async executeToolCalls(
    toolCalls: Array<{ toolCallId: string; toolName: string; input: unknown }>,
    currentSources: SourceItem[],
    currentContext: string | null,
    conversation: ModelMessage[]
  ): Promise<{
    resultParts: ToolResultPart[]
    extraMessages: ModelMessage[]
    pendingMessages: PendingMessage[]
    keepResponseReason: string | null
    sources: SourceItem[]
    retrievedContext: string | null
    addedContext: Map<string, string>
  }> {
    const resultParts: ToolResultPart[] = []
    const extraMessages: ModelMessage[] = []
    const pendingMessages: PendingMessage[] = []
    let keepResponseReason: string | null = null
    let sources = currentSources
    let retrievedContext = currentContext
    const addedContext = new Map<string, string>()

    const sendMessageCalls = toolCalls.filter((tc) => tc.toolName === AgentToolNames.SEND_MESSAGE)
    const keepResponseCalls = this.config.allowNoMessageOutput
      ? toolCalls.filter((tc) => tc.toolName === KEEP_RESPONSE_TOOL_NAME)
      : []
    const agentToolCalls = toolCalls.filter(
      (tc) =>
        tc.toolName !== AgentToolNames.SEND_MESSAGE &&
        (!this.config.allowNoMessageOutput || tc.toolName !== KEEP_RESPONSE_TOOL_NAME)
    )
    const earlyCalls = agentToolCalls.filter((tc) => this.toolMap.get(tc.toolName)?.config.executionPhase === "early")
    const normalCalls = agentToolCalls.filter((tc) => this.toolMap.get(tc.toolName)?.config.executionPhase !== "early")

    const ordered = [...earlyCalls, ...normalCalls]
    const outcomes: ToolCallOutcome[] = []
    for (let from = 0; from < ordered.length; ) {
      let to = from + 1
      if (readsOnly(ordered[from]!.toolName)) {
        while (to < ordered.length && to - from < MAX_PARALLEL_READS && readsOnly(ordered[to]!.toolName)) to++
      }
      const settled = await Promise.allSettled(ordered.slice(from, to).map((tc) => this.runToolCall(tc, conversation)))
      for (const result of settled) {
        if (result.status === "rejected") throw result.reason
        outcomes.push(result.value)
      }
      from = to
    }

    for (const outcome of outcomes) {
      resultParts.push(outcome.resultPart)
      if (outcome.extraMessage) extraMessages.push(outcome.extraMessage)
      if (outcome.sources && outcome.sources.length > 0) sources = mergeSourceItems(sources, outcome.sources)
      const newCtx = outcome.systemContext?.trim()
      if (newCtx) {
        retrievedContext = retrievedContext ? `${retrievedContext}\n\n${newCtx}` : newCtx
        addedContext.set(outcome.resultPart.toolCallId, newCtx)
      }
    }

    for (const tc of sendMessageCalls) {
      pendingMessages.push({
        content: (tc.input as { content: string }).content,
        sources: sources.length > 0 ? [...sources] : undefined,
      })
      resultParts.push(
        makeToolResult(
          tc,
          JSON.stringify({ status: "pending", message: "Message staged. Will be sent after checking for new context." })
        )
      )
    }

    for (const tc of keepResponseCalls) {
      const reason = (tc.input as { reason?: unknown }).reason
      keepResponseReason =
        typeof reason === "string" && reason.trim().length > 0
          ? reason.trim()
          : "No substantive changes were needed after reconsidering the updated context."
      resultParts.push(
        makeToolResult(
          tc,
          JSON.stringify({
            status: "accepted",
            message: "Keeping existing response unchanged.",
            reason: keepResponseReason,
          })
        )
      )
    }

    return { resultParts, extraMessages, pendingMessages, keepResponseReason, sources, retrievedContext, addedContext }
  }

  private async runToolCall(
    tc: { toolCallId: string; toolName: string; input: unknown },
    conversation: ModelMessage[]
  ): Promise<ToolCallOutcome> {
    const agentTool = this.toolMap.get(tc.toolName)
    if (!agentTool) {
      await this.emit({
        type: "tool:error",
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        error: `Unknown tool: ${tc.toolName}`,
        durationMs: 0,
      })
      return { resultPart: makeToolResult(tc, JSON.stringify({ error: `Unknown tool: ${tc.toolName}` })) }
    }

    const validated = agentTool.config.inputSchema.safeParse(tc.input)
    if (!validated.success) {
      const detail = validated.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ")
      await this.emit({
        type: "tool:error",
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        error: `Invalid arguments: ${detail}`,
        durationMs: 0,
      })
      return {
        resultPart: makeToolResult(
          tc,
          JSON.stringify({
            error: `Those arguments don't match ${tc.toolName}'s schema: ${detail}. Fix them and call it again.`,
          })
        ),
      }
    }
    const toolInput = validated.data

    const stepType = agentTool.config.trace.stepType
    await this.emit({
      type: "tool:start",
      toolCallId: tc.toolCallId,
      toolName: tc.toolName,
      stepType,
      input: tc.input,
      hidden: agentTool.config.trace.hidden,
    })
    const startTime = Date.now()

    let concern: ToolGuardianConcern | Error | null = null
    const { guardianConcern } = agentTool.config
    if (guardianConcern) {
      try {
        concern = await guardianConcern(toolInput, { toolCallId: tc.toolCallId, messages: conversation })
      } catch (error) {
        concern = error instanceof Error ? error : new Error(String(error))
      }
    } else if (requiresGuardianReview(tierOfBuiltTool(agentTool))) {
      concern = "user_request"
    }
    if (concern) {
      const verdict = await this.reviewGuardedCall(agentTool, { ...tc, input: toolInput }, concern, conversation)
      if (!verdict.allowed) {
        return { resultPart: makeToolResult(tc, JSON.stringify(denialResult(tc.toolName, verdict.reason))) }
      }
    }

    try {
      const onProgress = (substep: string) => {
        void this.emit({
          type: "tool:progress",
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          stepType,
          substep,
        })
      }
      const signal = this.config.toolSignalProvider?.(tc.toolCallId, tc.toolName)

      const toolResult = await agentTool.config.execute(toolInput as any, {
        toolCallId: tc.toolCallId,
        onProgress,
        signal,
      })
      const durationMs = Date.now() - startTime

      const traceContent = agentTool.config.trace.formatContent(toolInput, toolResult)
      const traceSources = agentTool.config.trace.extractSources?.(toolInput, toolResult)
      const traceEffects = resolveToolEffects(tc.toolName, agentTool.config.trace.effects?.(toolInput, toolResult))

      await this.emit({
        type: "tool:complete",
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        input: tc.input,
        output: toolResult.output,
        durationMs,
        ...(toolResult.provenanceStreamIds?.length ? { provenanceStreamIds: toolResult.provenanceStreamIds } : {}),
        trace: {
          stepType: agentTool.config.trace.stepType,
          content: traceContent,
          sources: traceSources,
          ...(traceEffects.length > 0 ? { effects: traceEffects } : {}),
        },
      })

      if (toolResult.injectionScreen === "suspect") {
        logger.warn({ toolName: tc.toolName }, "Tool output flagged as carrying text addressed to the model")
      }

      return {
        resultPart: makeToolResult(
          tc,
          protectToolOutputText(toolResult.output, { injectionScreen: toolResult.injectionScreen })
        ),
        sources: toolResult.sources,
        systemContext: toolResult.systemContext,
        extraMessage:
          toolResult.multimodal && toolResult.multimodal.length > 0
            ? {
                role: "user",
                content: [
                  { type: "text" as const, text: untrustedMediaNote(tc.toolName) },
                  ...toolResult.multimodal.map((m) =>
                    m.type === "image"
                      ? { type: "file" as const, data: m.url, mediaType: "image" }
                      : {
                          type: "file" as const,
                          data: m.data,
                          mediaType: m.mediaType,
                          ...(m.filename ? { filename: m.filename } : {}),
                        }
                  ),
                ],
              }
            : undefined,
      }
    } catch (error) {
      const durationMs = Date.now() - startTime
      await this.emit({
        type: "tool:error",
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        error: String(error),
        durationMs,
      })
      if (error instanceof AISpendDeniedError) throw error
      return { resultPart: makeToolResult(tc, JSON.stringify({ error: String(error) })) }
    }
  }

  private async commitMessage(
    pending: { content: string; sources: SourceItem[] },
    sent: { ids: string[]; contents: string[] }
  ): Promise<number> {
    const content = this.config.repairMessageContent
      ? await this.config.repairMessageContent(pending.content).catch((error) => {
          logger.warn({ error }, "Message reference repair failed; sending unrepaired content")
          return pending.content
        })
      : pending.content
    const sendResult = await this.config.sendMessage({ content, sources: pending.sources })
    const operation = sendResult.operation ?? "created"
    sent.ids.push(sendResult.messageId)
    sent.contents.push(content)

    const traceSources =
      pending.sources.length > 0
        ? pending.sources.map((s) => ({
            type: (s.type ?? "web") as TraceSource["type"],
            title: s.title,
            url: s.url,
            snippet: s.snippet,
          }))
        : undefined

    await this.emit({
      type: operation === "edited" ? "message:edited" : "message:sent",
      messageId: sendResult.messageId,
      content,
      sources: traceSources,
    })

    return 1
  }

  private async findInvalidPendingMessage(
    pendingMessages: PendingMessage[]
  ): Promise<{ content: string; reason: string } | null> {
    if (!this.config.validateFinalResponse) return null

    for (const pending of pendingMessages) {
      const reason = await this.config.validateFinalResponse(pending.content)
      if (reason) return { content: pending.content, reason }
    }

    return null
  }

  private prepareConversationForModel(conversation: ModelMessage[]): ModelMessage[] {
    const lastMessage = conversation.at(-1)
    if (!lastMessage || (lastMessage.role !== "assistant" && lastMessage.role !== "system")) {
      return conversation
    }

    const continuationPrompt = this.config.allowNoMessageOutput
      ? "Review the conversation above and follow the system instructions, then call keep_response or send_message."
      : "Continue from the conversation above and follow the system instructions."

    return [...conversation, { role: "user", content: continuationPrompt }]
  }

  private pushRuntimePrompt(conversation: ModelMessage[], content: string): void {
    conversation.push({ role: "user", content })
  }

  private async injectNewMessages(
    newMessages: NewMessageInfo[],
    lastProcessedSequence: bigint,
    nm: NonNullable<AgentRuntimeConfig["newMessages"]>,
    conversation: ModelMessage[]
  ): Promise<bigint> {
    await nm.awaitAttachments(newMessages.map((m) => m.messageId))

    const maxSequence = newMessages.reduce((max, m) => (m.sequence > max ? m.sequence : max), lastProcessedSequence)
    await nm.updateSequence(nm.sessionId, maxSequence)

    await this.emit({ type: "context:received", messages: newMessages })

    const userMessages: ModelMessage[] = newMessages.map((m) => ({
      role: "user" as const,
      content: formatNewMessageForModel(m),
    }))
    conversation.push(...userMessages)

    return maxSequence
  }

  private async emit(event: AgentEvent): Promise<void> {
    for (const observer of this.observers) {
      try {
        await observer.handle(event)
      } catch (err) {
        logger.warn({ err, eventType: event.type }, "Observer failed to handle event")
      }
    }
  }

  private extractInputSummary(): string | undefined {
    const lastUserMsg = [...this.config.messages].reverse().find((m) => m.role === "user")
    if (!lastUserMsg) return undefined
    return typeof lastUserMsg.content === "string" ? lastUserMsg.content : JSON.stringify(lastUserMsg.content)
  }
}
