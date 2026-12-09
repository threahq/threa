import type { Pool } from "pg"
import type { Server } from "socket.io"
import type { AgentStepType, AgentToolEffect, ToolVerificationStatus, TraceSource } from "@threahq/types"
import { AgentSessionRepository } from "./session-repository"
import { emitAgentActivityEnded, emitAgentActivityStarted } from "./activity-indicator"
import { stepId as generateStepId } from "../../lib/id"

interface TraceEmitterDeps {
  io: Server
  pool: Pool
}

export class TraceEmitter {
  constructor(private readonly deps: TraceEmitterDeps) {}

  forSession(params: {
    sessionId: string
    workspaceId: string
    streamId: string
    triggerMessageId: string | null
    personaName: string
    parentStreamId?: string
    parentMessageId?: string
  }): SessionTrace {
    return new SessionTrace(this.deps, params)
  }
}

export class SessionTrace {
  private stepNumber = 0
  private messageCount = 0
  private readonly sessionRoom: string
  private readonly streamRoom: string
  private readonly parentRoom: string | null

  constructor(
    private readonly deps: TraceEmitterDeps,
    private readonly params: {
      sessionId: string
      workspaceId: string
      streamId: string
      triggerMessageId: string | null
      personaName: string
      parentStreamId?: string
      parentMessageId?: string
    }
  ) {
    this.sessionRoom = `ws:${params.workspaceId}:agent_session:${params.sessionId}`
    this.streamRoom = `ws:${params.workspaceId}:stream:${params.streamId}`
    this.parentRoom = params.parentStreamId ? `ws:${params.workspaceId}:stream:${params.parentStreamId}` : null
  }

  async startStep(params: { stepType: AgentStepType; content?: string }): Promise<ActiveStep> {
    this.stepNumber++
    if (params.stepType === "message_sent" || params.stepType === "message_edited") this.messageCount++
    const now = new Date()

    const step = await AgentSessionRepository.upsertStep(this.deps.pool, this.params.workspaceId, {
      id: generateStepId(),
      sessionId: this.params.sessionId,
      stepNumber: this.stepNumber,
      stepType: params.stepType,
      content: params.content,
      startedAt: now,
    })
    const stepId = step.id
    const startedAt = step.startedAt ?? now
    const stepNumber = step.stepNumber
    const stepType = step.stepType
    const stepContent = step.content ?? params.content

    await AgentSessionRepository.updateCurrentStepType(
      this.deps.pool,
      this.params.workspaceId,
      this.params.sessionId,
      stepType
    )

    this.deps.io.to(this.sessionRoom).emit("agent_session:step:started", {
      sessionId: this.params.sessionId,
      step: {
        id: stepId,
        sessionId: this.params.sessionId,
        stepNumber,
        stepType,
        content: stepContent,
        startedAt: startedAt.toISOString(),
      },
    })

    const progressPayload = {
      workspaceId: this.params.workspaceId,
      streamId: this.params.streamId,
      sessionId: this.params.sessionId,
      triggerMessageId: this.params.triggerMessageId,
      personaName: this.params.personaName,
      stepCount: stepNumber,
      messageCount: this.messageCount,
      currentStepType: stepType,
      threadStreamId: this.params.parentStreamId ? this.params.streamId : undefined,
      parentMessageId: this.params.parentMessageId,
    }
    let target = this.deps.io.to(this.streamRoom)
    if (this.parentRoom) {
      target = target.to(this.parentRoom)
    }
    target.emit("agent_session:progress", progressPayload)

    return new ActiveStep(this.deps, {
      workspaceId: this.params.workspaceId,
      stepId,
      sessionId: this.params.sessionId,
      sessionRoom: this.sessionRoom,
      startedAt,
    })
  }

  emitSubstep(params: { stepType: AgentStepType; substep: string }): void {
    const payload = {
      workspaceId: this.params.workspaceId,
      streamId: this.params.streamId,
      sessionId: this.params.sessionId,
      triggerMessageId: this.params.triggerMessageId,
      stepType: params.stepType,
      substep: params.substep,
      updatedAt: new Date().toISOString(),
    }
    let target = this.deps.io.to(this.streamRoom)
    if (this.parentRoom) {
      target = target.to(this.parentRoom)
    }
    target.emit("agent_session:substep", payload)
    this.deps.io.to(this.sessionRoom).emit("agent_session:substep", payload)
  }

  notifyActivityStarted(): void {
    if (!this.params.parentStreamId || !this.params.parentMessageId) return
    emitAgentActivityStarted(this.deps.io, {
      workspaceId: this.params.workspaceId,
      sessionId: this.params.sessionId,
      triggerMessageId: this.params.triggerMessageId,
      personaName: this.params.personaName,
      threadStreamId: this.params.streamId,
      target: { parentStreamId: this.params.parentStreamId, parentMessageId: this.params.parentMessageId },
    })
  }

  notifyActivityEnded(): void {
    emitAgentActivityEnded(this.deps.io, {
      workspaceId: this.params.workspaceId,
      streamId: this.params.streamId,
      parentStreamId: this.params.parentStreamId,
      sessionId: this.params.sessionId,
      triggerMessageId: this.params.triggerMessageId,
    })
  }
}

export class ActiveStep {
  constructor(
    private readonly deps: TraceEmitterDeps,
    private readonly params: {
      workspaceId: string
      stepId: string
      sessionId: string
      sessionRoom: string
      startedAt: Date
    }
  ) {}

  progress(data: { content?: string }): void {
    this.deps.io.to(this.params.sessionRoom).emit("agent_session:step:progress", {
      sessionId: this.params.sessionId,
      stepId: this.params.stepId,
      content: data.content,
    })
  }

  async updateSubsteps(substeps: Array<{ text: string; at: string }>): Promise<void> {
    await AgentSessionRepository.updateStep(this.deps.pool, this.params.workspaceId, this.params.stepId, {
      content: JSON.stringify({ substeps }),
      requireRunning: true,
    })
  }

  async verify(params: { status: ToolVerificationStatus; reason?: string }): Promise<void> {
    await AgentSessionRepository.updateStep(this.deps.pool, this.params.workspaceId, this.params.stepId, {
      verification: { status: params.status, ...(params.reason ? { reason: params.reason } : {}) },
    })

    this.deps.io.to(this.params.sessionRoom).emit("agent_session:step:verification", {
      sessionId: this.params.sessionId,
      stepId: this.params.stepId,
      verification: { status: params.status, reason: params.reason },
    })
  }

  async effects(effects: AgentToolEffect[]): Promise<void> {
    await AgentSessionRepository.updateStep(this.deps.pool, this.params.workspaceId, this.params.stepId, { effects })
  }

  async complete(params?: {
    content?: string
    sources?: TraceSource[]
    messageId?: string
    durationMs?: number
  }): Promise<void> {
    const completedAt =
      params?.durationMs !== undefined ? new Date(this.params.startedAt.getTime() + params.durationMs) : new Date()

    const updated = await AgentSessionRepository.updateStep(
      this.deps.pool,
      this.params.workspaceId,
      this.params.stepId,
      {
        content: params?.content,
        sources: params?.sources,
        messageId: params?.messageId,
        completedAt,
      }
    )

    this.deps.io.to(this.params.sessionRoom).emit("agent_session:step:completed", {
      sessionId: this.params.sessionId,
      step: updated
        ? {
            id: updated.id,
            sessionId: updated.sessionId,
            stepNumber: updated.stepNumber,
            stepType: updated.stepType,
            content: updated.content,
            sources: updated.sources,
            messageId: updated.messageId,
            verification: updated.verification,
            effects: updated.effects,
            startedAt: updated.startedAt.toISOString(),
            completedAt: updated.completedAt?.toISOString(),
          }
        : { id: this.params.stepId, completedAt: completedAt.toISOString() },
    })
  }
}
