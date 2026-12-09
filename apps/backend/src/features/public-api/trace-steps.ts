import { randomUUID } from "crypto"
import type { Pool, PoolClient } from "pg"
import type { Server } from "socket.io"
import {
  AgentStepTypes,
  StepFramePhases,
  type AgentStepType,
  type AuthorType,
  type StepFramePhase,
} from "@threahq/types"
import {
  TraceProjector,
  type AgentEvent,
  type TraceStepFinalize,
  type TraceStepRecord,
  type TraceStepSink,
  type TraceSubstepEntry,
} from "@threahq/agent-runtime"
import { withTransaction, type Querier } from "../../db"
import { stepId as generateStepId } from "../../lib/id"
import { AgentSessionRepository, type AgentSessionStep, type ParentActivityTarget } from "../agents"

export function serializeTraceStep(step: AgentSessionStep) {
  return {
    id: step.id,
    sessionId: step.sessionId,
    stepNumber: step.stepNumber,
    stepType: step.stepType,
    content: (step.content ?? undefined) as string | undefined,
    sources: step.sources ?? undefined,
    messageId: step.messageId ?? undefined,
    tokensUsed: step.tokensUsed ?? undefined,
    verification: step.verification,
    effects: step.effects,
    duration: step.completedAt && step.startedAt ? step.completedAt.getTime() - step.startedAt.getTime() : undefined,
    startedAt: step.startedAt.toISOString(),
    completedAt: step.completedAt?.toISOString(),
    contentCiphertext: step.contentCiphertext ?? undefined,
    contentEnvelope: step.contentEnvelope ?? undefined,
  }
}

export function botInvocationStepEvents(frame: { stepType: AgentStepType; content: string }): AgentEvent[] {
  if (frame.stepType === AgentStepTypes.THINKING) {
    return [{ type: "thinking", content: frame.content, durationMs: 0 }]
  }
  const toolCallId = randomUUID()
  return [
    {
      type: "tool:start",
      toolCallId,
      toolName: frame.stepType,
      stepType: frame.stepType,
      input: {},
    },
    {
      type: "tool:complete",
      toolCallId,
      toolName: frame.stepType,
      input: {},
      output: frame.content,
      durationMs: 0,
      trace: { stepType: frame.stepType, content: frame.content },
    },
  ]
}

interface BotOpenStep {
  stepType: AgentStepType
}

interface BotInvocationTraceSinkDeps {
  pool: Pool | PoolClient
  io: Server
  workspaceId: string
  sessionId: string
  streamId: string
  triggerMessageId: string | null
  personaName: string
  parent?: ParentActivityTarget | null
}

export class BotInvocationTraceSink implements TraceStepSink<BotOpenStep> {
  lastStep: AgentSessionStep | null = null
  pendingClientStepId: string | undefined = undefined

  constructor(private readonly deps: BotInvocationTraceSinkDeps) {}

  pendingPhase: StepFramePhase | undefined = undefined
  pendingDurationMs: number | undefined = undefined

  async record(step: TraceStepRecord): Promise<void> {
    const { pool, sessionId } = this.deps
    const completedAt = new Date()
    const clientStepId = this.pendingClientStepId
    const phase = this.pendingPhase
    const frameDurationMs = this.pendingDurationMs
    const durationMs = frameDurationMs ?? step.durationMs ?? 0
    this.pendingClientStepId = undefined
    this.pendingPhase = undefined
    this.pendingDurationMs = undefined
    const started = phase === StepFramePhases.STARTED
    const stepId = generateStepId()
    const outcome = await withTransaction(pool, async (client) => {
      const finalize = (key: string) =>
        AgentSessionRepository.finalizeStepByClientStepId(client, this.deps.workspaceId, {
          sessionId,
          clientStepId: key,
          stepType: step.stepType,
          content: step.content,
          completedAt,
          durationMs: frameDurationMs,
        })
      if (clientStepId && !started) {
        const finalized = await finalize(clientStepId)
        if (finalized) return { step: finalized, event: "finalized" as const }
      }
      const inserted = await AgentSessionRepository.appendStep(client, this.deps.workspaceId, {
        id: stepId,
        sessionId,
        stepType: step.stepType,
        content: step.content,
        sources: step.sources,
        messageId: step.messageId,
        startedAt: started ? completedAt : new Date(completedAt.getTime() - durationMs),
        completedAt: started ? undefined : completedAt,
        clientStepId,
      })
      if (inserted.id !== stepId) {
        if (clientStepId && !started && !inserted.completedAt) {
          const finalized = await finalize(clientStepId)
          if (finalized) return { step: finalized, event: "finalized" as const }
        }
        return { step: inserted, event: null }
      }
      await AgentSessionRepository.updateCurrentStepType(client, this.deps.workspaceId, sessionId, inserted.stepType)
      return { step: inserted, event: started ? ("started" as const) : ("inserted" as const) }
    })
    this.lastStep = outcome.step
    if (outcome.event === null) return
    const room = `ws:${this.deps.workspaceId}:agent_session:${sessionId}`
    const payload = { sessionId, step: serializeTraceStep(outcome.step) }
    if (outcome.event === "started") {
      this.deps.io.to(room).emit("agent_session:step:started", payload)
    } else {
      this.deps.io.to(room).emit("agent_session:step:completed", payload)
    }
    if (outcome.event !== "finalized") this.emitProgress(outcome.step)
  }

  private emitProgress(step: AgentSessionStep): void {
    const { io, workspaceId, sessionId, streamId, triggerMessageId, personaName, parent } = this.deps
    let progress = io.to(`ws:${workspaceId}:stream:${streamId}`)
    if (parent) progress = progress.to(`ws:${workspaceId}:stream:${parent.parentStreamId}`)
    progress.emit("agent_session:progress", {
      workspaceId,
      streamId,
      sessionId,
      triggerMessageId,
      personaName,
      stepCount: step.stepNumber,
      messageCount: 0,
      currentStepType: step.stepType,
      threadStreamId: parent ? streamId : undefined,
      parentMessageId: parent?.parentMessageId,
    })
  }

  async open(params: { stepType: AgentStepType }): Promise<BotOpenStep> {
    return { stepType: params.stepType }
  }

  async complete(_step: BotOpenStep, final: TraceStepFinalize): Promise<void> {
    await this.record({
      stepType: final.stepType,
      content: final.content,
      sources: final.sources,
      messageId: final.messageId,
      durationMs: final.durationMs,
    })
  }

  async verify(): Promise<void> {
    throw new Error(
      "BotInvocationTraceSink cannot record a guardian verdict; guarded tools must not run on this surface"
    )
  }

  async effects(): Promise<void> {
    throw new Error("BotInvocationTraceSink cannot record tool effects; mutating tools must not run on this surface")
  }
  async substep(params: { stepType: AgentStepType; text: string; snapshot: TraceSubstepEntry[] }): Promise<void> {
    const { io, workspaceId, sessionId, streamId, triggerMessageId, parent } = this.deps
    const payload = {
      workspaceId,
      streamId,
      sessionId,
      triggerMessageId,
      stepType: params.stepType,
      substep: params.text,
      updatedAt: new Date().toISOString(),
    }
    let stream = io.to(`ws:${workspaceId}:stream:${streamId}`)
    if (parent) stream = stream.to(`ws:${workspaceId}:stream:${parent.parentStreamId}`)
    stream.emit("agent_session:substep", payload)
    io.to(`ws:${workspaceId}:agent_session:${sessionId}`).emit("agent_session:substep", payload)
  }
}

export function createBotInvocationTraceProjector(deps: BotInvocationTraceSinkDeps): {
  projector: TraceProjector<BotOpenStep>
  sink: BotInvocationTraceSink
} {
  const sink = new BotInvocationTraceSink(deps)
  return { projector: new TraceProjector(sink), sink }
}

class SynthesizedTraceSink implements TraceStepSink<BotOpenStep> {
  readonly steps: AgentSessionStep[] = []

  async verify(): Promise<void> {
    throw new Error("SynthesizedTraceSink cannot record a guardian verdict; guarded tools must not run on this surface")
  }

  async effects(): Promise<void> {
    throw new Error("SynthesizedTraceSink cannot record tool effects; mutating tools must not run on this surface")
  }

  constructor(
    private readonly db: Querier,
    private readonly workspaceId: string,
    private readonly sessionId: string
  ) {}

  async record(step: TraceStepRecord): Promise<void> {
    const completedAt = new Date()
    this.steps.push(
      await AgentSessionRepository.appendStep(this.db, this.workspaceId, {
        id: generateStepId(),
        sessionId: this.sessionId,
        stepType: step.stepType,
        content: step.content,
        sources: step.sources,
        messageId: step.messageId,
        startedAt: new Date(completedAt.getTime() - (step.durationMs ?? 0)),
        completedAt,
      })
    )
  }

  async open(params: { stepType: AgentStepType }): Promise<BotOpenStep> {
    return { stepType: params.stepType }
  }

  async complete(_step: BotOpenStep, final: TraceStepFinalize): Promise<void> {
    await this.record({
      stepType: final.stepType,
      content: final.content,
      sources: final.sources,
      messageId: final.messageId,
      durationMs: final.durationMs,
    })
  }

  async substep(): Promise<void> {}
}

export async function synthesizeReplyOnlyBotTrace(
  db: Querier,
  params: {
    workspaceId: string
    sessionId: string
    trigger: { messageId: string; authorName: string; authorType: AuthorType; createdAt: string; content: string }
    reply: { messageId: string; content: string }
  }
): Promise<AgentSessionStep[]> {
  const sink = new SynthesizedTraceSink(db, params.workspaceId, params.sessionId)
  const projector = new TraceProjector(sink)
  await projector.handle({
    type: "context:received",
    messages: [{ ...params.trigger, isTrigger: true }],
    extras: { synthesized: true },
  })
  await projector.handle({ type: "message:sent", messageId: params.reply.messageId, content: params.reply.content })
  return sink.steps
}
