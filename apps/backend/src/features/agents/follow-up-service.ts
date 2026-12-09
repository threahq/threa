import type { Pool, PoolClient } from "pg"
import { withTransaction } from "../../db"
import { agentFollowUpId, agentFollowUpQueueId, queueId, eventId, streamContextItemId } from "../../lib/id"
import { QueueRepository } from "@threahq/backend-common"
import { JobQueues, enqueueThreaJob, type PersonaAgentJobData } from "../../lib/queue"
import { OutboxRepository } from "../../lib/outbox"
import { logger } from "../../lib/logger"
import {
  AuthorTypes,
  type AuthorType,
  type AgentFollowUpScheduledEventPayload,
  type AgentFollowUpCancelledEventPayload,
} from "@threahq/types"
import { assertStreamWritable, StreamEventRepository, StreamRepository } from "../streams"
import { MessageRepository } from "../messaging"
import { AgentSessionRepository } from "./session-repository"
import { StreamContextRepository, contextSnippet } from "../stream-context"
import { AgentFollowUpRepository, type AgentFollowUp } from "./follow-up-repository"

const FOLLOW_UP_OUTBOX_EVENT_TYPE = {
  "agent:follow_up_scheduled": "stream:agent_follow_up_scheduled",
  "agent:follow_up_cancelled": "stream:agent_follow_up_cancelled",
} as const

export interface FollowUpLimitResolver {
  getSettings(workspaceId: string): Promise<{ maxPendingFollowUps: number }>
}

interface AgentFollowUpServiceDeps {
  pool: Pool
  workspaceSettingsService: FollowUpLimitResolver
}

export interface ScheduleFollowUpParams {
  workspaceId: string
  streamId: string
  requestedStreamId: string
  initiatingUserId: string
  personaId: string
  sessionId: string
  sourceConversationId: string | null
  note: string
  scheduledFor: Date
}

export type ScheduleFollowUpResult =
  | { ok: true; followUp: AgentFollowUp; pendingCount: number; limit: number }
  | { ok: false; reason: "cap_reached"; pendingCount: number; limit: number }

export type UpdateFollowUpResult =
  | { ok: true; followUp: AgentFollowUp }
  | { ok: false; reason: "not_found" | "not_pending" }

export class AgentFollowUpService {
  private readonly pool: Pool
  private readonly workspaceSettingsService: FollowUpLimitResolver

  constructor(deps: AgentFollowUpServiceDeps) {
    this.pool = deps.pool
    this.workspaceSettingsService = deps.workspaceSettingsService
  }

  private async resolveFollowUpLimit(workspaceId: string): Promise<number> {
    const settings = await this.workspaceSettingsService.getSettings(workspaceId)
    return settings.maxPendingFollowUps
  }

  async schedule(params: ScheduleFollowUpParams): Promise<ScheduleFollowUpResult> {
    const limit = await this.resolveFollowUpLimit(params.workspaceId)

    return withTransaction(this.pool, async (client) => {
      await assertStreamWritable(client, {
        workspaceId: params.workspaceId,
        streamId: params.requestedStreamId,
        principal: { kind: "user", userId: params.initiatingUserId },
      })

      await AgentFollowUpRepository.acquireStreamCapLock(client, params.workspaceId, params.streamId)

      const inserted = await AgentFollowUpRepository.insertIfUnderCap(
        client,
        {
          id: agentFollowUpId(),
          workspaceId: params.workspaceId,
          streamId: params.streamId,
          personaId: params.personaId,
          sessionId: params.sessionId,
          sourceConversationId: params.sourceConversationId,
          note: params.note,
          scheduledFor: params.scheduledFor,
        },
        limit
      )

      if (!inserted) {
        const pendingCount = await AgentFollowUpRepository.countPending(client, params.workspaceId, params.streamId)
        return { ok: false, reason: "cap_reached", pendingCount, limit }
      }

      const queueMessageId = await enqueueThreaJob(client, {
        queueName: JobQueues.AGENT_FOLLOW_UP_FIRE,
        workspaceId: params.workspaceId,
        payload: { workspaceId: params.workspaceId, followUpId: inserted.id },
        processAfter: inserted.scheduledFor,
        generateId: agentFollowUpQueueId,
      })
      await AgentFollowUpRepository.setQueueMessageId(client, params.workspaceId, inserted.id, queueMessageId)

      await this.appendFollowUpEvent(client, {
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        eventType: "agent:follow_up_scheduled",
        payload: {
          followUpId: inserted.id,
          note: inserted.note,
          scheduledFor: inserted.scheduledFor.toISOString(),
          sourceConversationId: inserted.sourceConversationId,
        },
        actorId: params.personaId,
        actorType: AuthorTypes.PERSONA,
      })

      const stream = await StreamRepository.findById(client, params.workspaceId, params.streamId)
      if (!stream) {
        logger.warn(
          { workspaceId: params.workspaceId, streamId: params.streamId, followUpId: inserted.id },
          "Follow-up scheduled against a missing stream row, skipping context landmark"
        )
      }
      if (stream && stream.e2eEnabled !== true) {
        await StreamContextRepository.insertMany(client, [
          {
            id: streamContextItemId(),
            workspaceId: params.workspaceId,
            streamId: params.streamId,
            rootStreamId: stream.rootStreamId ?? stream.id,
            category: "follow_up",
            refKind: "follow_up",
            refId: inserted.id,
            groupKey: inserted.id,
            sourceMessageId: null,
            authorId: null,
            occurredAt: inserted.createdAt,
            sequence: null,
            snippet: contextSnippet(inserted.note),
            detail: { note: inserted.note },
          },
        ])
      }

      const pendingCount = await AgentFollowUpRepository.countPending(client, params.workspaceId, params.streamId)
      return { ok: true, followUp: { ...inserted, queueMessageId }, pendingCount, limit }
    })
  }

  async getById(params: { workspaceId: string; followUpId: string }): Promise<AgentFollowUp | null> {
    return AgentFollowUpRepository.findById(this.pool, params.workspaceId, params.followUpId)
  }

  async listPending(params: { workspaceId: string; streamId: string }): Promise<AgentFollowUp[]> {
    return AgentFollowUpRepository.listPending(this.pool, params.workspaceId, params.streamId)
  }

  async cancel(params: {
    workspaceId: string
    id: string
    streamId?: string
    cancelledBy?: { actorId: string; actorType: AuthorType }
  }): Promise<AgentFollowUp | null> {
    return withTransaction(this.pool, async (client) => {
      const cancelled = params.streamId
        ? await AgentFollowUpRepository.markCancelledInStream(client, params.workspaceId, params.streamId, params.id)
        : await AgentFollowUpRepository.markCancelled(client, params.workspaceId, params.id)
      if (!cancelled) return null
      if (cancelled.queueMessageId) {
        await QueueRepository.cancelById(client, cancelled.queueMessageId)
      }

      const actor = params.cancelledBy ?? { actorId: cancelled.personaId, actorType: AuthorTypes.PERSONA }
      await this.appendFollowUpEvent(client, {
        workspaceId: params.workspaceId,
        streamId: cancelled.streamId,
        eventType: "agent:follow_up_cancelled",
        payload: { followUpId: cancelled.id },
        actorId: actor.actorId,
        actorType: actor.actorType,
      })
      return cancelled
    })
  }

  private async appendFollowUpEvent(
    client: PoolClient,
    params: {
      workspaceId: string
      streamId: string
      eventType: keyof typeof FOLLOW_UP_OUTBOX_EVENT_TYPE
      payload: AgentFollowUpScheduledEventPayload | AgentFollowUpCancelledEventPayload
      actorId: string
      actorType: AuthorType
    }
  ): Promise<void> {
    const event = await StreamEventRepository.insert(client, {
      id: eventId(),
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      eventType: params.eventType,
      payload: params.payload,
      actorId: params.actorId,
      actorType: params.actorType,
    })
    await OutboxRepository.insert(client, FOLLOW_UP_OUTBOX_EVENT_TYPE[params.eventType], {
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      event,
    })
  }

  async update(params: {
    workspaceId: string
    streamId: string
    requestedStreamId: string
    initiatingUserId: string
    id: string
    note?: string
    scheduledFor?: Date
  }): Promise<UpdateFollowUpResult> {
    return withTransaction(this.pool, async (client) => {
      await assertStreamWritable(client, {
        workspaceId: params.workspaceId,
        streamId: params.requestedStreamId,
        principal: { kind: "user", userId: params.initiatingUserId },
      })

      const updated = await AgentFollowUpRepository.updatePending(client, {
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        id: params.id,
        note: params.note ?? null,
        scheduledFor: params.scheduledFor ?? null,
      })
      if (!updated) {
        const existing = await AgentFollowUpRepository.findById(client, params.workspaceId, params.id)
        if (!existing || existing.streamId !== params.streamId) return { ok: false, reason: "not_found" }
        return { ok: false, reason: "not_pending" }
      }

      if (params.scheduledFor !== undefined) {
        if (updated.queueMessageId) {
          await QueueRepository.cancelById(client, updated.queueMessageId)
        }
        const queueMessageId = await enqueueThreaJob(client, {
          queueName: JobQueues.AGENT_FOLLOW_UP_FIRE,
          workspaceId: params.workspaceId,
          payload: { workspaceId: params.workspaceId, followUpId: params.id },
          processAfter: updated.scheduledFor,
          generateId: agentFollowUpQueueId,
        })
        await AgentFollowUpRepository.setQueueMessageId(client, params.workspaceId, params.id, queueMessageId)
        return { ok: true, followUp: { ...updated, queueMessageId } }
      }

      return { ok: true, followUp: updated }
    })
  }

  async fire(params: { workspaceId: string; followUpId: string }): Promise<{ fired: boolean }> {
    return withTransaction(this.pool, async (client) => {
      const pending = await AgentFollowUpRepository.findById(client, params.workspaceId, params.followUpId)
      if (!pending) return { fired: false }
      const sourceSession = await AgentSessionRepository.findById(client, params.workspaceId, pending.sessionId)
      const triggerMessage = sourceSession?.triggerMessageId
        ? await MessageRepository.findById(client, params.workspaceId, sourceSession.triggerMessageId)
        : null
      if (!sourceSession || !triggerMessage || triggerMessage.authorType !== AuthorTypes.USER) {
        logger.warn({ ...params }, "agent follow-up fire rejected without an initiating user")
        await this.terminalizePending(client, pending)
        return { fired: false }
      }
      try {
        await assertStreamWritable(client, {
          workspaceId: pending.workspaceId,
          streamId: pending.streamId,
          principal: { kind: "user", userId: triggerMessage.authorId },
        })
      } catch (error) {
        const denial = error as { code?: string }
        if (denial.code !== "STREAM_READ_ONLY" && denial.code !== "STREAM_NOT_FOUND") throw error
        logger.warn({ ...params }, "agent follow-up fire denied by stream authority")
        await this.terminalizePending(client, pending)
        return { fired: false }
      }
      const fired = await AgentFollowUpRepository.markFired(client, params.workspaceId, params.followUpId)
      if (!fired) {
        logger.debug({ ...params }, "agent follow-up fire skipped — not pending (cancelled or already fired)")
        return { fired: false }
      }

      await this.enqueuePersonaTurn(client, fired, triggerMessage.authorId)
      logger.info(
        { workspaceId: fired.workspaceId, followUpId: fired.id, streamId: fired.streamId, personaId: fired.personaId },
        "agent follow-up fired"
      )
      return { fired: true }
    })
  }

  private async terminalizePending(client: PoolClient, pending: AgentFollowUp): Promise<void> {
    const cancelled = await AgentFollowUpRepository.markCancelled(client, pending.workspaceId, pending.id)
    if (!cancelled) return
    if (cancelled.queueMessageId) await QueueRepository.cancelById(client, cancelled.queueMessageId)
    await this.appendFollowUpEvent(client, {
      workspaceId: cancelled.workspaceId,
      streamId: cancelled.streamId,
      eventType: "agent:follow_up_cancelled",
      payload: { followUpId: cancelled.id },
      actorId: cancelled.personaId,
      actorType: AuthorTypes.PERSONA,
    })
  }

  private async enqueuePersonaTurn(
    client: PoolClient,
    followUp: AgentFollowUp,
    initiatingUserId: string
  ): Promise<void> {
    const payload: PersonaAgentJobData = {
      workspaceId: followUp.workspaceId,
      streamId: followUp.streamId,
      messageId: `followup_${followUp.id}`,
      personaId: followUp.personaId,
      triggeredBy: initiatingUserId,
      followUpId: followUp.id,
    }
    await enqueueThreaJob(client, {
      queueName: JobQueues.PERSONA_AGENT,
      workspaceId: followUp.workspaceId,
      payload,
      processAfter: new Date(),
      generateId: queueId,
    })
  }
}
