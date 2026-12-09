import {
  AgentReconsiderationDecisions,
  AgentStepTypes,
  type AgentStepType,
  type AgentToolEffect,
  type ToolVerificationStatus,
  type TraceSource,
} from "@threahq/types"
import type { AgentEvent, TraceContextMessage } from "./agent-events"
import type { AgentObserver } from "./agent-observer"

export interface TraceStepRecord {
  stepType: AgentStepType
  content: string
  sources?: TraceSource[]
  messageId?: string
  durationMs?: number
}

export interface TraceStepFinalize {
  stepType: AgentStepType
  content: string
  sources?: TraceSource[]
  messageId?: string
  durationMs?: number
}

export interface TraceSubstepEntry {
  text: string
  at: string
}

export interface TraceStepSink<OpenStep> {
  record(step: TraceStepRecord): Promise<void>
  open(params: { stepType: AgentStepType }): Promise<OpenStep>
  complete(step: OpenStep, final: TraceStepFinalize): Promise<void>
  substep(params: {
    stepType: AgentStepType
    step: OpenStep
    text: string
    snapshot: TraceSubstepEntry[]
    toolCallId: string
    toolName: string
  }): Promise<void>
  verify(params: { step: OpenStep; status: ToolVerificationStatus; reason: string }): Promise<void>
  effects(params: { step: OpenStep; effects: AgentToolEffect[] }): Promise<void>
}

export class TraceProjector<OpenStep = unknown> implements AgentObserver {
  private readonly openByToolCallId = new Map<string, OpenStep>()
  private readonly substepsByToolCallId = new Map<string, TraceSubstepEntry[]>()
  private readonly hiddenToolCallIds = new Set<string>()

  constructor(private readonly sink: TraceStepSink<OpenStep>) {}

  async record(step: TraceStepRecord): Promise<void> {
    await this.sink.record(step)
  }

  async handle(event: AgentEvent): Promise<void> {
    switch (event.type) {
      case "thinking": {
        await this.sink.record({
          stepType: AgentStepTypes.THINKING,
          content: event.content,
          durationMs: event.durationMs,
        })
        break
      }

      case "tool:start": {
        if (event.hidden) {
          this.hiddenToolCallIds.add(event.toolCallId)
          break
        }
        const step = await this.sink.open({ stepType: event.stepType })
        this.openByToolCallId.set(event.toolCallId, step)
        this.substepsByToolCallId.set(event.toolCallId, [])
        break
      }

      case "tool:progress": {
        const text = event.substep?.trim()
        if (!text) break
        const step = this.openByToolCallId.get(event.toolCallId)
        const log = this.substepsByToolCallId.get(event.toolCallId)
        if (!step || !log) break
        log.push({ text, at: new Date().toISOString() })
        await this.sink.substep({
          stepType: event.stepType,
          step,
          text,
          snapshot: [...log],
          toolCallId: event.toolCallId,
          toolName: event.toolName,
        })
        break
      }

      case "tool:verification": {
        const step = this.openByToolCallId.get(event.toolCallId)
        if (!step) break
        await this.sink.verify({ step, status: event.status, reason: event.reason })
        break
      }

      case "tool:complete": {
        const step = this.openByToolCallId.get(event.toolCallId)
        this.openByToolCallId.delete(event.toolCallId)
        this.substepsByToolCallId.delete(event.toolCallId)
        this.hiddenToolCallIds.delete(event.toolCallId)
        if (!step) break
        let effectsError: unknown
        if (event.trace.effects && event.trace.effects.length > 0) {
          try {
            await this.sink.effects({ step, effects: event.trace.effects })
          } catch (error) {
            effectsError = error
          }
        }
        await this.sink.complete(step, {
          stepType: event.trace.stepType,
          content: event.trace.content,
          sources: event.trace.sources,
          durationMs: event.durationMs,
        })
        if (effectsError) throw effectsError
        break
      }

      case "tool:error": {
        const content = `${event.toolName} failed: ${event.error}`
        const step = this.openByToolCallId.get(event.toolCallId)
        this.openByToolCallId.delete(event.toolCallId)
        this.substepsByToolCallId.delete(event.toolCallId)
        if (step) {
          await this.sink.complete(step, {
            stepType: AgentStepTypes.TOOL_ERROR,
            content,
            durationMs: event.durationMs,
          })
        } else if (!this.hiddenToolCallIds.has(event.toolCallId)) {
          await this.sink.record({
            stepType: AgentStepTypes.TOOL_ERROR,
            content,
            durationMs: event.durationMs,
          })
        }
        this.hiddenToolCallIds.delete(event.toolCallId)
        break
      }

      case "message:sent": {
        await this.sink.record({
          stepType: AgentStepTypes.MESSAGE_SENT,
          content: event.content,
          messageId: event.messageId,
          sources: event.sources,
        })
        break
      }

      case "message:edited": {
        await this.sink.record({
          stepType: AgentStepTypes.MESSAGE_EDITED,
          content: event.content,
          messageId: event.messageId,
          sources: event.sources,
        })
        break
      }

      case "response:kept": {
        await this.sink.record({
          stepType: AgentStepTypes.RECONSIDERING,
          content: JSON.stringify({
            decision: AgentReconsiderationDecisions.KEPT_PREVIOUS_RESPONSE,
            reason: event.reason,
          }),
        })
        break
      }

      case "context:received": {
        await this.sink.record({
          stepType: AgentStepTypes.CONTEXT_RECEIVED,
          content: JSON.stringify({ messages: event.messages.map(toTraceMessage), ...event.extras }),
        })
        break
      }

      case "reconsidering": {
        await this.sink.record({
          stepType: AgentStepTypes.RECONSIDERING,
          content: JSON.stringify({
            draftResponse: event.draft,
            newMessages: event.newMessages.map(toTraceMessage),
          }),
        })
        break
      }

      case "session:start":
      case "session:end":
      case "session:error":
        break

      default: {
        const unhandled: never = event
        throw new Error(`Unhandled AgentEvent: ${JSON.stringify(unhandled)}`)
      }
    }
  }
}

function toTraceMessage(m: TraceContextMessage) {
  return {
    messageId: m.messageId,
    changeType: m.changeType,
    authorName: m.authorName,
    authorType: m.authorType,
    createdAt: m.createdAt,
    content: m.content.slice(0, 300),
    isTrigger: m.isTrigger,
  }
}
