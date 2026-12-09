import {
  TraceProjector,
  type TraceStepFinalize,
  type TraceStepRecord,
  type TraceStepSink,
  type TraceSubstepEntry,
} from "@threahq/agent-runtime"
import type { AgentStepType, AgentToolEffect, ToolVerificationStatus } from "@threahq/types"
import type { ActiveStep, SessionTrace } from "../trace-emitter"
import { logger } from "../../../lib/logger"

export class SessionTraceStepSink implements TraceStepSink<ActiveStep> {
  constructor(private readonly trace: SessionTrace) {}

  async record(step: TraceStepRecord): Promise<void> {
    const active = await this.trace.startStep({ stepType: step.stepType, content: step.content })
    await active.complete({
      content: step.content,
      sources: step.sources,
      messageId: step.messageId,
      durationMs: step.durationMs,
    })
  }

  async open(params: { stepType: AgentStepType }): Promise<ActiveStep> {
    return this.trace.startStep({ stepType: params.stepType })
  }

  async complete(step: ActiveStep, final: TraceStepFinalize): Promise<void> {
    await step.complete({
      content: final.content,
      sources: final.sources,
      messageId: final.messageId,
      durationMs: final.durationMs,
    })
  }

  async verify(params: { step: ActiveStep; status: ToolVerificationStatus; reason: string }): Promise<void> {
    await params.step.verify({ status: params.status, reason: params.reason })
  }

  async effects(params: { step: ActiveStep; effects: AgentToolEffect[] }): Promise<void> {
    await params.step.effects(params.effects)
  }

  async substep(params: {
    stepType: AgentStepType
    step: ActiveStep
    text: string
    snapshot: TraceSubstepEntry[]
    toolCallId: string
    toolName: string
  }): Promise<void> {
    this.trace.emitSubstep({ stepType: params.stepType, substep: params.text })

    void params.step.updateSubsteps(params.snapshot).catch((err) => {
      logger.warn({ err, toolCallId: params.toolCallId, toolName: params.toolName }, "Failed to persist substep update")
    })
  }
}

export function createSessionTraceProjector(trace: SessionTrace): TraceProjector<ActiveStep> {
  return new TraceProjector(new SessionTraceStepSink(trace))
}
