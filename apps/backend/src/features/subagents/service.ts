import type { Pool, PoolClient } from "pg"
import { withTransaction, type Querier } from "../../db"
import { eventId, queueId, streamId, subagentKickoffId, subagentRunId } from "../../lib/id"
import { OutboxRepository } from "../../lib/outbox"
import { logger } from "../../lib/logger"
import { JobQueues, enqueueThreaJob, type PersonaAgentJobData } from "../../lib/queue"
import {
  AuthorTypes,
  type AuthorType,
  type SubagentCreatedEventPayload,
  type SubagentFailureReason,
  type SubagentStatusChangedEventPayload,
} from "@threahq/types"
import { StreamEventRepository, StreamRepository } from "../streams"
import type { CreateThreadParams } from "../streams"
import { SUBAGENT_EXPIRY_SWEEP_LIMIT, SUBAGENT_IDLE_EXPIRY_DAYS } from "./config"
import { SubagentRunRepository, type SubagentRun } from "./repository"

const SUBAGENT_OUTBOX_EVENT_TYPE = {
  "subagent:created": "stream:subagent_created",
  "subagent:status_changed": "stream:subagent_status_changed",
} as const

export interface SubagentThreadCreator {
  createThreadOn(client: Querier, params: CreateThreadParams): Promise<{ id: string }>
}

interface SubagentServiceDeps {
  pool: Pool
  streamService: SubagentThreadCreator
  stopThreadSession?: (params: { workspaceId: string; threadStreamId: string }) => Promise<boolean>
  idleExpiryDays?: number
}

export interface CreateSubagentParams {
  workspaceId: string
  parentStreamId: string
  parentSessionId: string | null
  triggerMessageId: string | null
  sourceConversationId: string | null
  personaId: string
  model: string
  createdBy: string
  title: string
  brief: string
}

export interface CreatedSubagent {
  run: SubagentRun
  threadStreamId: string
}

export class SubagentService {
  private readonly pool: Pool
  private readonly streamService: SubagentThreadCreator
  private readonly stopThreadSession?: SubagentServiceDeps["stopThreadSession"]
  private readonly idleExpiryDays: number

  constructor(deps: SubagentServiceDeps) {
    this.pool = deps.pool
    this.streamService = deps.streamService
    this.stopThreadSession = deps.stopThreadSession
    this.idleExpiryDays = deps.idleExpiryDays ?? SUBAGENT_IDLE_EXPIRY_DAYS
  }

  async create(params: CreateSubagentParams): Promise<CreatedSubagent> {
    return withTransaction(this.pool, async (client) => {
      const id = subagentRunId()
      const cardEventId = eventId()
      const threadStreamId = streamId()

      const parentStream = await StreamRepository.findById(client, params.workspaceId, params.parentStreamId)
      if (!parentStream) {
        throw new Error(`Subagent parent stream not found: ${params.parentStreamId}`)
      }
      const scopeStreamId = parentStream.rootStreamId ?? parentStream.id

      const payload: SubagentCreatedEventPayload = {
        subagentId: id,
        title: params.title,
        model: params.model,
        personaId: params.personaId,
        threadStreamId,
        createdBy: params.createdBy,
        sourceConversationId: params.sourceConversationId,
      }
      const cardEvent = await StreamEventRepository.insert(client, {
        id: cardEventId,
        workspaceId: params.workspaceId,
        streamId: params.parentStreamId,
        eventType: "subagent:created",
        payload,
        actorId: params.personaId,
        actorType: AuthorTypes.PERSONA,
      })

      const thread = await this.streamService.createThreadOn(client, {
        id: threadStreamId,
        workspaceId: params.workspaceId,
        parentStreamId: params.parentStreamId,
        parentAnchorId: cardEventId,
        createdBy: params.createdBy,
      })
      if (thread.id !== threadStreamId) {
        throw new Error(`Subagent thread id mismatch: expected ${threadStreamId}, got ${thread.id}`)
      }

      const run = await SubagentRunRepository.insert(client, {
        id,
        workspaceId: params.workspaceId,
        parentStreamId: params.parentStreamId,
        scopeStreamId,
        parentSessionId: params.parentSessionId,
        triggerMessageId: params.triggerMessageId,
        cardEventId,
        threadStreamId,
        personaId: params.personaId,
        model: params.model,
        createdBy: params.createdBy,
        title: params.title,
        brief: params.brief,
      })

      await OutboxRepository.insert(client, SUBAGENT_OUTBOX_EVENT_TYPE["subagent:created"], {
        workspaceId: params.workspaceId,
        streamId: params.parentStreamId,
        event: cardEvent,
      })

      await this.enqueueKickoff(client, run)

      return { run, threadStreamId }
    })
  }

  async getById(params: { workspaceId: string; id: string }): Promise<SubagentRun | null> {
    return SubagentRunRepository.findById(this.pool, params.workspaceId, params.id)
  }

  async findActiveByThreadStream(params: { workspaceId: string; threadStreamId: string }): Promise<SubagentRun | null> {
    return SubagentRunRepository.findActiveByThreadStreamId(this.pool, params.workspaceId, params.threadStreamId)
  }

  async reportBack(params: {
    workspaceId: string
    id: string
    resultMessageId: string
    lastAgentMessageAt?: Date
  }): Promise<SubagentRun | null> {
    return withTransaction(this.pool, async (client) => {
      const completed = await SubagentRunRepository.complete(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        resultMessageId: params.resultMessageId,
      })
      if (!completed) return null
      await this.appendStatusEvent(client, completed, {
        actorId: completed.personaId,
        actorType: AuthorTypes.PERSONA,
        lastAgentMessageAt: params.lastAgentMessageAt ?? new Date(),
      })
      return completed
    })
  }

  async cancel(params: {
    workspaceId: string
    id: string
    parentStreamId?: string
    cancelledBy: { actorId: string; actorType: AuthorType }
  }): Promise<SubagentRun | null> {
    const cancelled = await withTransaction(this.pool, async (client) => {
      const cancelled = await SubagentRunRepository.cancel(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        parentStreamId: params.parentStreamId,
      })
      if (!cancelled) return null
      await this.appendStatusEvent(client, cancelled, params.cancelledBy)
      return cancelled
    })
    if (!cancelled) return null

    if (this.stopThreadSession) {
      try {
        await this.stopThreadSession({
          workspaceId: cancelled.workspaceId,
          threadStreamId: cancelled.threadStreamId,
        })
      } catch (err) {
        logger.warn(
          { err, subagentId: cancelled.id, threadStreamId: cancelled.threadStreamId },
          "Failed to stop the subagent's live session after cancelling the run"
        )
      }
    }
    return cancelled
  }

  async failByThreadStreamInTransaction(
    client: Querier,
    params: { workspaceId: string; threadStreamId: string; reason: SubagentFailureReason; runId?: string }
  ): Promise<SubagentRun | null> {
    const failed = await SubagentRunRepository.failByThreadStreamId(client, params)
    if (!failed) return null
    await this.appendStatusEvent(client, failed, { actorType: AuthorTypes.SYSTEM })
    return failed
  }

  async noteAgentSpokeInTransaction(
    client: Querier,
    params: { workspaceId: string; threadStreamId: string; at: Date }
  ): Promise<SubagentRun | null> {
    const run = await SubagentRunRepository.lockActiveByThreadStreamId(
      client,
      params.workspaceId,
      params.threadStreamId
    )
    if (!run) return null
    await this.appendStatusEvent(client, run, {
      actorId: run.personaId,
      actorType: AuthorTypes.PERSONA,
      lastAgentMessageAt: params.at,
    })
    await SubagentRunRepository.touchActive(client, { workspaceId: params.workspaceId, id: run.id })
    return run
  }

  async requeue(params: {
    workspaceId: string
    id: string
    scopeStreamId: string
    requeuedBy: { actorId: string; actorType: AuthorType }
  }): Promise<SubagentRun | null> {
    return withTransaction(this.pool, async (client) => {
      const reactivated = await SubagentRunRepository.requeue(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        scopeStreamId: params.scopeStreamId,
      })
      if (!reactivated) return null
      await this.appendStatusEvent(client, reactivated, params.requeuedBy)
      await this.enqueueKickoff(client, reactivated)
      return reactivated
    })
  }

  async expireIdleRuns(): Promise<SubagentRun[]> {
    return withTransaction(this.pool, async (client) => {
      const expired = await SubagentRunRepository.expireIdle(client, {
        idleDays: this.idleExpiryDays,
        limit: SUBAGENT_EXPIRY_SWEEP_LIMIT,
      })
      for (const run of expired) {
        await this.appendStatusEvent(client, run, { actorType: AuthorTypes.SYSTEM })
      }
      if (expired.length > 0) {
        logger.info(
          { count: expired.length, subagentIds: expired.map((run) => run.id) },
          "subagent runs expired by sweep"
        )
      }
      return expired
    })
  }

  private async enqueueKickoff(client: PoolClient, run: SubagentRun): Promise<void> {
    const payload: PersonaAgentJobData = {
      workspaceId: run.workspaceId,
      streamId: run.threadStreamId,
      messageId: subagentKickoffId(),
      personaId: run.personaId,
      triggeredBy: run.createdBy,
      subagentRunId: run.id,
    }
    await enqueueThreaJob(client, {
      queueName: JobQueues.PERSONA_AGENT,
      workspaceId: run.workspaceId,
      payload,
      processAfter: new Date(),
      generateId: queueId,
    })
  }

  private async appendStatusEvent(
    client: Querier,
    run: SubagentRun,
    actor: { actorId?: string; actorType: AuthorType; lastAgentMessageAt?: Date }
  ): Promise<void> {
    const payload: SubagentStatusChangedEventPayload = {
      subagentId: run.id,
      status: run.status,
      statusNote: run.statusNote,
      resultMessageId: run.resultMessageId,
      lastAgentMessageAt: actor.lastAgentMessageAt?.toISOString() ?? null,
    }
    const event = await StreamEventRepository.insert(client, {
      id: eventId(),
      workspaceId: run.workspaceId,
      streamId: run.parentStreamId,
      eventType: "subagent:status_changed",
      payload,
      actorId: actor.actorId,
      actorType: actor.actorType,
    })
    await OutboxRepository.insert(client, SUBAGENT_OUTBOX_EVENT_TYPE["subagent:status_changed"], {
      workspaceId: run.workspaceId,
      streamId: run.parentStreamId,
      event,
    })
  }
}
