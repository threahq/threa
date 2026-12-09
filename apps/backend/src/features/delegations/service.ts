import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { withTransaction } from "../../db"
import { delegationId, eventId, streamContextItemId } from "../../lib/id"
import { OutboxRepository } from "../../lib/outbox"
import { logger } from "../../lib/logger"
import {
  AuthorTypes,
  type AuthorType,
  type DelegationCreatedEventPayload,
  type DelegationReopenReason,
  type DelegationStatusChangedEventPayload,
} from "@threahq/types"
import { assertStreamWritable, StreamEventRepository, StreamRepository, type StreamWritePrincipal } from "../streams"
import { StreamContextRepository, contextSnippet } from "../stream-context"
import { hashCallbackToken } from "../agents"
import { DELEGATION_CLAIM_TTL_SECONDS } from "./config"
import { DelegatedTaskRepository, type DelegatedTask, type DelegatedTaskWithEvent } from "./repository"

const DELEGATION_OUTBOX_EVENT_TYPE = {
  "delegation:created": "stream:delegation_created",
  "delegation:status_changed": "stream:delegation_status_changed",
} as const

interface DelegationServiceDeps {
  pool: Pool
  claimTtlSeconds?: number
}

export interface CreateDelegationParams {
  workspaceId: string
  streamId: string
  sessionId: string | null
  sourceConversationId: string | null
  createdByKind: AuthorType
  createdById: string
  title: string
  brief: string
  contextRefs: string[]
}

export type ClaimDelegationResult =
  | { ok: true; delegation: DelegatedTask; claimToken: string }
  | { ok: false; reason: "not_found" | "not_open" }

export class DelegationService {
  private readonly pool: Pool
  private readonly claimTtlSeconds: number

  constructor(deps: DelegationServiceDeps) {
    this.pool = deps.pool
    this.claimTtlSeconds = deps.claimTtlSeconds ?? DELEGATION_CLAIM_TTL_SECONDS
  }

  async create(params: CreateDelegationParams): Promise<DelegatedTask> {
    return this.createWithAuthority(params)
  }

  async createGenerated(
    principal: StreamWritePrincipal,
    params: CreateDelegationParams & { requestedStreamId: string }
  ): Promise<DelegatedTask> {
    return this.createWithAuthority(params, principal)
  }

  private async createWithAuthority(
    params: CreateDelegationParams & { requestedStreamId?: string },
    principal?: StreamWritePrincipal
  ): Promise<DelegatedTask> {
    return withTransaction(this.pool, async (client) => {
      if (principal) {
        await assertStreamWritable(client, {
          workspaceId: params.workspaceId,
          streamId: params.requestedStreamId ?? params.streamId,
          principal,
        })
      }
      const inserted = await DelegatedTaskRepository.insert(client, {
        id: delegationId(),
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        sessionId: params.sessionId,
        sourceConversationId: params.sourceConversationId,
        createdByKind: params.createdByKind,
        createdById: params.createdById,
        title: params.title,
        brief: params.brief,
        contextRefs: params.contextRefs,
      })

      const payload: DelegationCreatedEventPayload = {
        delegationId: inserted.id,
        title: inserted.title,
        brief: inserted.brief,
        contextRefs: inserted.contextRefs,
        sourceConversationId: inserted.sourceConversationId,
      }
      await this.appendDelegationEvent(client, {
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        eventType: "delegation:created",
        payload,
        actorId: params.createdById,
        actorType: params.createdByKind,
      })

      const stream = await StreamRepository.findById(client, params.workspaceId, params.streamId)
      if (!stream) {
        logger.warn(
          { workspaceId: params.workspaceId, streamId: params.streamId, delegationId: inserted.id },
          "Delegation created against a missing stream row, skipping context landmark"
        )
      }
      if (stream && stream.e2eEnabled !== true) {
        await StreamContextRepository.insertMany(client, [
          {
            id: streamContextItemId(),
            workspaceId: params.workspaceId,
            streamId: params.streamId,
            rootStreamId: stream.rootStreamId ?? stream.id,
            category: "delegation",
            refKind: "delegation",
            refId: inserted.id,
            groupKey: inserted.id,
            sourceMessageId: null,
            authorId: params.createdByKind === AuthorTypes.USER ? params.createdById : null,
            occurredAt: inserted.createdAt,
            sequence: null,
            snippet: contextSnippet(inserted.title),
            detail: { title: inserted.title },
          },
        ])
      }

      return inserted
    })
  }

  async getById(params: { workspaceId: string; id: string }): Promise<DelegatedTask | null> {
    return DelegatedTaskRepository.findById(this.pool, params.workspaceId, params.id)
  }

  async getByIdWithEvent(params: { workspaceId: string; id: string }): Promise<DelegatedTaskWithEvent | null> {
    return DelegatedTaskRepository.findByIdWithEvent(this.pool, params.workspaceId, params.id)
  }

  async listOpen(params: { workspaceId: string; since?: Date }): Promise<DelegatedTask[]> {
    return DelegatedTaskRepository.listOpen(this.pool, params.workspaceId, { since: params.since })
  }

  async listByStream(params: { workspaceId: string; streamId: string }): Promise<DelegatedTaskWithEvent[]> {
    return DelegatedTaskRepository.listByStream(this.pool, params.workspaceId, params.streamId)
  }

  async cancel(params: {
    workspaceId: string
    id: string
    streamId?: string
    cancelledBy: { actorId: string; actorType: AuthorType }
  }): Promise<DelegatedTask | null> {
    return withTransaction(this.pool, async (client) => {
      const cancelled = await DelegatedTaskRepository.markCancelled(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        streamId: params.streamId,
      })
      if (!cancelled) return null
      await this.appendStatusEvent(client, cancelled, params.cancelledBy)
      return cancelled
    })
  }

  async markDone(params: {
    workspaceId: string
    id: string
    streamId?: string
    completedBy: { actorId: string; actorType: AuthorType }
  }): Promise<DelegatedTask | null> {
    return withTransaction(this.pool, async (client) => {
      const done = await DelegatedTaskRepository.markDone(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        streamId: params.streamId,
      })
      if (!done) return null
      await this.appendStatusEvent(client, done, params.completedBy)
      return done
    })
  }

  async claim(params: {
    workspaceId: string
    id: string
    claimedByLabel: string
    idempotencyKey?: string
  }): Promise<ClaimDelegationResult> {
    const claimToken = randomUUID()
    const result = await withTransaction(this.pool, async (client) => {
      const claimed = await DelegatedTaskRepository.claim(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        claimTokenHash: hashCallbackToken(claimToken),
        claimIdempotencyKey: params.idempotencyKey ?? null,
        claimedByLabel: params.claimedByLabel,
        ttlSeconds: this.claimTtlSeconds,
      })
      if (!claimed) return null
      await this.appendStatusEvent(client, claimed, SYSTEM_ACTOR)
      return claimed
    })
    if (result) return { ok: true, delegation: result, claimToken }

    if (params.idempotencyKey) {
      const rekeyed = await DelegatedTaskRepository.reclaimByIdempotencyKey(this.pool, {
        workspaceId: params.workspaceId,
        id: params.id,
        claimIdempotencyKey: params.idempotencyKey,
        claimTokenHash: hashCallbackToken(claimToken),
        ttlSeconds: this.claimTtlSeconds,
      })
      if (rekeyed) return { ok: true, delegation: rekeyed, claimToken }
    }

    const existing = await DelegatedTaskRepository.findById(this.pool, params.workspaceId, params.id)
    return { ok: false, reason: existing ? "not_open" : "not_found" }
  }

  async release(params: { workspaceId: string; id: string; claimToken: string }): Promise<DelegatedTask | null> {
    return withTransaction(this.pool, async (client) => {
      const reopened = await DelegatedTaskRepository.release(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        claimTokenHash: hashCallbackToken(params.claimToken),
      })
      if (!reopened) return null
      await this.appendStatusEvent(client, reopened, SYSTEM_ACTOR, { reason: "claim_released" })
      return reopened
    })
  }

  async requeue(params: {
    workspaceId: string
    id: string
    streamId?: string
    requeuedBy: { actorId: string; actorType: AuthorType }
  }): Promise<DelegatedTask | null> {
    return withTransaction(this.pool, async (client) => {
      const reopened = await DelegatedTaskRepository.requeue(client, params)
      if (!reopened) return null
      await this.appendStatusEvent(client, reopened, params.requeuedBy, { reason: "requeued" })
      return reopened
    })
  }

  async heartbeat(params: { workspaceId: string; id: string; claimToken: string }): Promise<Date | null> {
    const renewed = await DelegatedTaskRepository.renewClaim(this.pool, {
      workspaceId: params.workspaceId,
      id: params.id,
      claimTokenHash: hashCallbackToken(params.claimToken),
      ttlSeconds: this.claimTtlSeconds,
    })
    return renewed?.claimExpiresAt ?? null
  }

  async markRunning(params: {
    workspaceId: string
    id: string
    claimToken: string
    statusNote?: string
  }): Promise<DelegatedTask | null> {
    return withTransaction(this.pool, async (client) => {
      const running = await DelegatedTaskRepository.markRunning(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        claimTokenHash: hashCallbackToken(params.claimToken),
        ttlSeconds: this.claimTtlSeconds,
        statusNote: params.statusNote ?? null,
      })
      if (!running) return null
      await this.appendStatusEvent(client, running, SYSTEM_ACTOR)
      return running
    })
  }

  async complete(params: {
    workspaceId: string
    id: string
    claimToken: string
    resultMessageId?: string
    threadStreamId?: string
  }): Promise<DelegatedTask | null> {
    return withTransaction(this.pool, (client) => this.completeInTransaction(client, params))
  }

  async findCreatedEventId(client: PoolClient, params: { workspaceId: string; id: string }): Promise<string | null> {
    return DelegatedTaskRepository.findCreatedEventId(client, params.workspaceId, params.id)
  }

  async findClaimedForUpdate(
    client: PoolClient,
    params: { workspaceId: string; id: string; claimToken: string }
  ): Promise<DelegatedTask | null> {
    return DelegatedTaskRepository.findClaimedForUpdate(client, {
      workspaceId: params.workspaceId,
      id: params.id,
      claimTokenHash: hashCallbackToken(params.claimToken),
    })
  }

  async completeInTransaction(
    client: PoolClient,
    params: { workspaceId: string; id: string; claimToken: string; resultMessageId?: string; threadStreamId?: string }
  ): Promise<DelegatedTask | null> {
    const completed = await DelegatedTaskRepository.complete(client, {
      workspaceId: params.workspaceId,
      id: params.id,
      claimTokenHash: hashCallbackToken(params.claimToken),
      resultMessageId: params.resultMessageId ?? null,
    })
    if (!completed) return null
    await this.appendStatusEvent(client, completed, SYSTEM_ACTOR, { threadStreamId: params.threadStreamId })
    return completed
  }

  async fail(params: {
    workspaceId: string
    id: string
    claimToken: string
    statusNote: string
  }): Promise<DelegatedTask | null> {
    return withTransaction(this.pool, async (client) => {
      const failed = await DelegatedTaskRepository.fail(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        claimTokenHash: hashCallbackToken(params.claimToken),
        statusNote: params.statusNote,
      })
      if (!failed) return null
      await this.appendStatusEvent(client, failed, SYSTEM_ACTOR)
      return failed
    })
  }

  async reopenLapsedClaims(): Promise<DelegatedTask[]> {
    return withTransaction(this.pool, async (client) => {
      const reopened = await DelegatedTaskRepository.reopenLapsedClaims(client)
      for (const delegation of reopened) {
        await this.appendStatusEvent(client, delegation, SYSTEM_ACTOR, { reason: "claim_expired" })
      }
      if (reopened.length > 0) {
        logger.info(
          { count: reopened.length, delegationIds: reopened.map((d) => d.id) },
          "delegation claims reopened by sweep"
        )
      }
      return reopened
    })
  }

  private async appendStatusEvent(
    client: PoolClient,
    delegation: DelegatedTask,
    actor: { actorId?: string; actorType: AuthorType },
    extra: { threadStreamId?: string; reason?: DelegationReopenReason } = {}
  ): Promise<void> {
    const payload: DelegationStatusChangedEventPayload = {
      delegationId: delegation.id,
      status: delegation.status,
      reason: extra.reason,
      claimedByLabel: delegation.claimedByLabel,
      resultMessageId: delegation.resultMessageId,
      threadStreamId: extra.threadStreamId,
      statusNote: delegation.statusNote,
    }
    await this.appendDelegationEvent(client, {
      workspaceId: delegation.workspaceId,
      streamId: delegation.streamId,
      eventType: "delegation:status_changed",
      payload,
      actorId: actor.actorId,
      actorType: actor.actorType,
    })
  }

  private async appendDelegationEvent(
    client: PoolClient,
    params: {
      workspaceId: string
      streamId: string
      eventType: keyof typeof DELEGATION_OUTBOX_EVENT_TYPE
      payload: DelegationCreatedEventPayload | DelegationStatusChangedEventPayload
      actorId?: string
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
    await OutboxRepository.insert(client, DELEGATION_OUTBOX_EVENT_TYPE[params.eventType], {
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      event,
    })
  }
}

const SYSTEM_ACTOR = { actorType: AuthorTypes.SYSTEM } as const
