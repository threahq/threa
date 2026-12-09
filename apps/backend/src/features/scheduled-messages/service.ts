import type { Pool, PoolClient } from "pg"
import {
  AuthorTypes,
  ScheduledMessageStatuses,
  type ScheduledMessageView,
  type JSONContent,
  type ConversationDirective,
} from "@threahq/types"
import { withTransaction } from "../../db"
import { HttpError, isUniqueViolation } from "../../lib/errors"
import "../workspaces"
import { OutboxRepository } from "../../lib/outbox"
import {
  assertStreamWritable,
  checkStreamAccess,
  createStreamReadOnlyError,
  findReadersWithoutAccess,
  resolveLockedStreamAuthorities,
  StreamRepository,
} from "../streams"
import { MessageRepository, ShareService, resolveMessageReferences } from "../messaging"
import { EventService } from "../messaging"
import { scheduledMessageId, scheduledMessageQueueId } from "../../lib/id"
import { QueueRepository } from "@threahq/backend-common"
import { JobQueues, enqueueThreaJob, type ScheduledMessageSendJobData } from "../../lib/queue"
import { logger } from "../../lib/logger"
import { ScheduledMessagesRepository, type ScheduledMessage } from "./repository"
import { toScheduledMessageView } from "./view"

interface ScheduledMessagesServiceDeps {
  pool: Pool
  eventService: EventService
}

export interface ScheduleParams {
  workspaceId: string
  userId: string
  streamId: string
  parentMessageId: string | null
  contentJson: JSONContent
  contentMarkdown: string
  attachmentIds: string[]
  metadata: Record<string, string> | null
  conversationDirective: ConversationDirective | null
  scheduledFor: Date
  clientMessageId: string | null
  confirmedPrivacyWarning?: boolean
}

export interface UpdateScheduledParams {
  workspaceId: string
  userId: string
  id: string
  expectedVersion: number
  contentJson?: JSONContent
  contentMarkdown?: string
  attachmentIds?: string[]
  metadata?: Record<string, string> | null
  scheduledFor?: Date
  confirmedPrivacyWarning?: boolean
}

export interface ListScheduledParams {
  workspaceId: string
  userId: string
  status: "pending" | "sent" | "failed" | "cancelled"
  streamId?: string
  limit?: number
  cursor?: string
}

const WORKER_FENCE_TTL_SECONDS = 10
const EDIT_LOCK_TTL_SECONDS = 10 * 60
const MIN_FUTURE_OFFSET_SECONDS = 5

export class ScheduledMessagesService {
  private readonly pool: Pool
  private readonly eventService: EventService

  constructor(deps: ScheduledMessagesServiceDeps) {
    this.pool = deps.pool
    this.eventService = deps.eventService
  }

  async schedule(params: ScheduleParams): Promise<ScheduledMessageView> {
    const clamped = clampToFuture(params.scheduledFor)

    try {
      return await withTransaction(this.pool, async (client) => {
        if (params.clientMessageId) {
          const existing = await ScheduledMessagesRepository.findByClientMessageId(
            client,
            params.workspaceId,
            params.userId,
            params.clientMessageId
          )
          if (existing) {
            await resolveLockedStreamAuthorities(client, {
              workspaceId: params.workspaceId,
              streamIds: [existing.streamId],
              principal: { kind: "user", userId: params.userId },
            })
            return toScheduledMessageView(existing)
          }
        }

        const authority = await assertStreamWritable(client, {
          workspaceId: params.workspaceId,
          streamId: params.streamId,
          principal: { kind: "user", userId: params.userId },
        })
        await this.assertSchedulingTransportSupported(client, authority.target)

        if (params.parentMessageId) {
          const parent = await MessageRepository.findById(client, params.workspaceId, params.parentMessageId)
          if (!parent || parent.deletedAt !== null) {
            throw new HttpError("Parent message not found", {
              status: 404,
              code: "SCHEDULED_MESSAGE_PARENT_UNAVAILABLE",
            })
          }
        }

        const consentedShareSourceIds = await scheduledShareConsent(client, {
          workspaceId: params.workspaceId,
          userId: params.userId,
          streamId: params.streamId,
          contentJson: params.contentJson,
          confirmedPrivacyWarning: params.confirmedPrivacyWarning,
        })

        const id = scheduledMessageId()
        const row: ScheduledMessage = await ScheduledMessagesRepository.insert(client, {
          id,
          workspaceId: params.workspaceId,
          userId: params.userId,
          streamId: params.streamId,
          parentMessageId: params.parentMessageId,
          contentJson: params.contentJson,
          contentMarkdown: params.contentMarkdown,
          attachmentIds: params.attachmentIds,
          metadata: params.metadata,
          conversationDirective: params.conversationDirective,
          consentedShareSourceIds,
          scheduledFor: clamped,
          clientMessageId: params.clientMessageId,
        })

        const queueId = await this.enqueueSendJob(client, row)
        const updated = (await ScheduledMessagesRepository.findById(client, params.workspaceId, params.userId, id)) ?? {
          ...row,
          queueMessageId: queueId,
        }

        const view = toScheduledMessageView(updated)
        await this.publishUpsert(client, view, params.userId)

        return view
      })
    } catch (err) {
      if (!params.clientMessageId || !isUniqueViolation(err, "idx_scheduled_messages_client_id")) throw err
      return withTransaction(this.pool, async (client) => {
        const winner = await ScheduledMessagesRepository.findByClientMessageId(
          client,
          params.workspaceId,
          params.userId,
          params.clientMessageId!
        )
        if (!winner) throw err
        await resolveLockedStreamAuthorities(client, {
          workspaceId: params.workspaceId,
          streamIds: [winner.streamId],
          principal: { kind: "user", userId: params.userId },
        })
        return toScheduledMessageView(winner)
      })
    }
  }

  async list(params: ListScheduledParams): Promise<{ scheduled: ScheduledMessageView[]; nextCursor: string | null }> {
    const limit = params.limit ?? 50
    const rows = await ScheduledMessagesRepository.listByUser(this.pool, params.workspaceId, params.userId, {
      status: params.status,
      streamId: params.streamId,
      limit: limit + 1,
      cursor: params.cursor,
    })

    const hasMore = rows.length > limit
    const pageRows = hasMore ? rows.slice(0, limit) : rows
    const nextCursor = hasMore ? (pageRows[pageRows.length - 1]?.id ?? null) : null

    return { scheduled: pageRows.map(toScheduledMessageView), nextCursor }
  }

  async getById(params: { workspaceId: string; userId: string; id: string }): Promise<ScheduledMessageView | null> {
    const row = await ScheduledMessagesRepository.findById(this.pool, params.workspaceId, params.userId, params.id)
    return row ? toScheduledMessageView(row) : null
  }

  async lockForEdit(params: {
    workspaceId: string
    userId: string
    id: string
  }): Promise<{ scheduled: ScheduledMessageView; editActiveUntil: Date }> {
    return withTransaction(this.pool, async (client) => {
      await this.assertPendingOrThrow(client, params)
      const bumped = await ScheduledMessagesRepository.bumpEditFence(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        ttlSeconds: EDIT_LOCK_TTL_SECONDS,
      })
      if (!bumped || !bumped.editActiveUntil) {
        throw new HttpError("Scheduled message no longer pending", {
          status: 409,
          code: "SCHEDULED_MESSAGE_NOT_PENDING",
        })
      }
      return {
        scheduled: toScheduledMessageView(bumped),
        editActiveUntil: bumped.editActiveUntil,
      }
    })
  }

  async releaseEditLock(params: { workspaceId: string; userId: string; id: string }): Promise<void> {
    await ScheduledMessagesRepository.releaseEditFence(this.pool, params.workspaceId, params.id)
  }

  async update(params: UpdateScheduledParams): Promise<ScheduledMessageView> {
    return withTransaction(this.pool, async (client) => {
      const existing = await this.findOwnedOrThrow(client, params)
      const authority = await assertStreamWritable(client, {
        workspaceId: params.workspaceId,
        streamId: existing.streamId,
        principal: { kind: "user", userId: params.userId },
      })
      await this.assertSchedulingTransportSupported(client, authority.target)
      this.assertRowPending(existing)
      const consentedShareSourceIds = params.contentJson
        ? await scheduledShareConsent(client, {
            workspaceId: params.workspaceId,
            userId: params.userId,
            streamId: existing.streamId,
            contentJson: params.contentJson,
            previousContentJson: existing.contentJson,
            consentedShareSourceIds: existing.consentedShareSourceIds,
            confirmedPrivacyWarning: params.confirmedPrivacyWarning,
          })
        : undefined

      const updated = await ScheduledMessagesRepository.update(client, {
        workspaceId: params.workspaceId,
        userId: params.userId,
        id: params.id,
        expectedVersion: params.expectedVersion,
        contentJson: params.contentJson,
        contentMarkdown: params.contentMarkdown,
        attachmentIds: params.attachmentIds,
        metadata: params.metadata,
        consentedShareSourceIds,
        scheduledFor: params.scheduledFor,
      })
      if (!updated) {
        throw new HttpError("Scheduled message was edited elsewhere", {
          status: 409,
          code: "SCHEDULED_MESSAGE_STALE_VERSION",
        })
      }

      const scheduledForChanged =
        params.scheduledFor !== undefined && params.scheduledFor.getTime() !== existing.scheduledFor.getTime()

      const finalRow =
        (await ScheduledMessagesRepository.findById(client, params.workspaceId, params.userId, params.id)) ?? updated

      if (finalRow.scheduledFor.getTime() <= Date.now()) {
        const flipped = await ScheduledMessagesRepository.tryStartSend(client, {
          workspaceId: params.workspaceId,
          id: params.id,
          ttlSeconds: WORKER_FENCE_TTL_SECONDS,
          bypassFence: true,
        })
        if (!flipped) {
          throw new HttpError("Scheduled message no longer pending", {
            status: 409,
            code: "SCHEDULED_MESSAGE_NOT_PENDING",
          })
        }
        if (existing.queueMessageId) {
          await QueueRepository.cancelById(client, existing.queueMessageId)
        }
        return await this.finalizeSendInTx(client, flipped)
      }

      if (scheduledForChanged) {
        if (existing.queueMessageId) {
          await QueueRepository.cancelById(client, existing.queueMessageId)
        }
        await this.enqueueSendJob(client, finalRow)
      }

      const view = toScheduledMessageView(finalRow)
      await this.publishUpsert(client, view, params.userId)

      return view
    })
  }

  async sendNow(params: { workspaceId: string; userId: string; id: string }): Promise<ScheduledMessageView> {
    return withTransaction(this.pool, async (client) => {
      const existing = await this.findOwnedOrThrow(client, params)
      const authority = await assertStreamWritable(client, {
        workspaceId: params.workspaceId,
        streamId: existing.streamId,
        principal: { kind: "user", userId: params.userId },
      })
      await this.assertSchedulingTransportSupported(client, authority.target)
      this.assertRowPending(existing)

      const claimed = await ScheduledMessagesRepository.tryStartSend(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        ttlSeconds: WORKER_FENCE_TTL_SECONDS,
        bypassFence: true,
        force: true,
      })
      if (!claimed) {
        throw new HttpError("Scheduled message no longer pending", {
          status: 409,
          code: "SCHEDULED_MESSAGE_NOT_PENDING",
        })
      }

      if (existing.queueMessageId) {
        await QueueRepository.cancelById(client, existing.queueMessageId)
      }

      return await this.finalizeSendInTx(client, claimed)
    })
  }

  async cancel(params: { workspaceId: string; userId: string; id: string }): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const existing = await this.assertPendingOrThrow(client, params, {
        notPendingMessage: (status) => `Cannot cancel ${status} scheduled message`,
      })

      const cancelled = await ScheduledMessagesRepository.cancel(client, params.workspaceId, params.userId, params.id)
      if (!cancelled) {
        throw new HttpError("Already sending or sent", {
          status: 409,
          code: "SCHEDULED_MESSAGE_ALREADY_SENDING",
        })
      }

      if (existing.queueMessageId) {
        await QueueRepository.cancelById(client, existing.queueMessageId)
      }

      await OutboxRepository.insert(client, "scheduled_message:cancelled", {
        workspaceId: params.workspaceId,
        targetUserId: params.userId,
        scheduledId: params.id,
      })
    })
  }

  async fire(params: {
    workspaceId: string
    scheduledMessageId: string
  }): Promise<{ fired: boolean; reschedule: boolean }> {
    return withTransaction(this.pool, async (client) => {
      const row = await ScheduledMessagesRepository.findByIdScoped(
        client,
        params.workspaceId,
        params.scheduledMessageId
      )
      if (!row) {
        logger.debug({ ...params }, "scheduled_message fire skipped — row missing")
        return { fired: false, reschedule: false }
      }
      if (row.status !== ScheduledMessageStatuses.PENDING) {
        logger.debug({ ...params, status: row.status }, "scheduled_message fire skipped — not pending")
        return { fired: false, reschedule: false }
      }
      if (row.scheduledFor.getTime() > Date.now()) {
        logger.debug(
          { ...params, scheduledFor: row.scheduledFor.toISOString() },
          "scheduled_message fire skipped — rescheduled to future"
        )
        return { fired: false, reschedule: false }
      }
      if (row.editActiveUntil && row.editActiveUntil.getTime() > Date.now()) {
        logger.debug(
          { ...params, editActiveUntil: row.editActiveUntil.toISOString() },
          "scheduled_message fire deferred — edit session active"
        )
        return { fired: false, reschedule: true }
      }

      try {
        await assertStreamWritable(client, {
          workspaceId: row.workspaceId,
          streamId: row.streamId,
          principal: { kind: "user", userId: row.userId },
        })
      } catch (error) {
        const denial = error as { code?: string; details?: { reason?: string } }
        if (denial.code !== "STREAM_READ_ONLY" && denial.code !== "STREAM_NOT_FOUND") throw error
        const reason = denial.code === "STREAM_NOT_FOUND" ? "not_a_member" : denial.details?.reason
        if (!reason) throw createStreamReadOnlyError("not_a_member")
        await ScheduledMessagesRepository.markFailed(client, {
          workspaceId: row.workspaceId,
          id: row.id,
          reason: `STREAM_READ_ONLY:${reason}`,
        })
        const view = await this.refetchView(client, row)
        if (view) await this.publishUpsert(client, view, row.userId)
        return { fired: false, reschedule: false }
      }

      const claimed = await ScheduledMessagesRepository.tryStartSend(client, {
        workspaceId: params.workspaceId,
        id: params.scheduledMessageId,
        ttlSeconds: WORKER_FENCE_TTL_SECONDS,
      })
      if (!claimed) {
        return { fired: false, reschedule: true }
      }

      try {
        await this.finalizeSendInTx(client, claimed)
        return { fired: true, reschedule: false }
      } catch (err) {
        const reason = err instanceof Error ? err.message : "unknown_error"
        logger.warn({ ...params, error: reason }, "scheduled_message fire failed")
        await ScheduledMessagesRepository.markFailed(client, {
          workspaceId: params.workspaceId,
          id: params.scheduledMessageId,
          reason,
        })
        const view = await this.refetchView(client, row)
        if (view) await this.publishUpsert(client, view, row.userId)
        return { fired: false, reschedule: false }
      }
    })
  }

  private async finalizeSendInTx(client: PoolClient, row: ScheduledMessage): Promise<ScheduledMessageView> {
    if (row.status === ScheduledMessageStatuses.SENT) {
      return toScheduledMessageView(row)
    }
    if (row.status !== ScheduledMessageStatuses.SENDING) {
      throw new Error(`finalizeSendInTx called with status=${row.status}`)
    }

    const { message } = await this.eventService.createMessageForPrincipalInTransaction(
      client,
      { kind: "user", userId: row.userId },
      {
        workspaceId: row.workspaceId,
        streamId: row.streamId,
        authorId: row.userId,
        authorType: AuthorTypes.USER,
        contentJson: row.contentJson,
        contentMarkdown: row.contentMarkdown,
        attachmentIds: row.attachmentIds.length > 0 ? row.attachmentIds : undefined,
        metadata: row.metadata ?? undefined,
        conversation: row.conversationDirective ?? undefined,
        clientMessageId: `scheduled:${row.id}`,
        consentedShareSourceIds: new Set(row.consentedShareSourceIds),
      }
    )

    const sent = await ScheduledMessagesRepository.markSent(client, {
      workspaceId: row.workspaceId,
      id: row.id,
      sentMessageId: message.id,
    })
    const finalRow = sent ?? { ...row, status: ScheduledMessageStatuses.SENT, sentMessageId: message.id }
    const view = toScheduledMessageView(finalRow)

    await OutboxRepository.insert(client, "scheduled_message:sent", {
      workspaceId: row.workspaceId,
      targetUserId: row.userId,
      scheduledId: row.id,
      sentMessageId: message.id,
      streamId: row.streamId,
      scheduled: view,
    })

    return view
  }

  private async refetchView(client: PoolClient, row: ScheduledMessage): Promise<ScheduledMessageView | null> {
    const fresh = await ScheduledMessagesRepository.findByIdScoped(client, row.workspaceId, row.id)
    return fresh ? toScheduledMessageView(fresh) : null
  }

  private async findOwnedOrThrow(
    client: PoolClient,
    params: { workspaceId: string; userId: string; id: string }
  ): Promise<ScheduledMessage> {
    const existing = await ScheduledMessagesRepository.findById(client, params.workspaceId, params.userId, params.id)
    if (!existing) {
      throw new HttpError("Scheduled message not found", {
        status: 404,
        code: "SCHEDULED_MESSAGE_NOT_FOUND",
      })
    }
    return existing
  }

  private assertRowPending(
    existing: ScheduledMessage,
    options?: { notPendingMessage?: (status: string) => string }
  ): void {
    if (existing.status !== ScheduledMessageStatuses.PENDING) {
      const buildMessage = options?.notPendingMessage ?? ((status: string) => `Scheduled message already ${status}`)
      throw new HttpError(buildMessage(existing.status), {
        status: 409,
        code:
          existing.status === ScheduledMessageStatuses.SENDING
            ? "SCHEDULED_MESSAGE_ALREADY_SENDING"
            : "SCHEDULED_MESSAGE_NOT_PENDING",
      })
    }
  }

  private async assertPendingOrThrow(
    client: PoolClient,
    params: { workspaceId: string; userId: string; id: string },
    options?: { notPendingMessage?: (status: string) => string }
  ): Promise<ScheduledMessage> {
    const existing = await this.findOwnedOrThrow(client, params)
    this.assertRowPending(existing, options)
    return existing
  }

  private publishUpsert(client: PoolClient, view: ScheduledMessageView, userId: string): Promise<unknown> {
    return OutboxRepository.insert(client, "scheduled_message:upserted", {
      workspaceId: view.workspaceId,
      targetUserId: userId,
      scheduled: view,
    })
  }

  private async enqueueSendJob(client: PoolClient, row: ScheduledMessage): Promise<string> {
    const payload: ScheduledMessageSendJobData = {
      workspaceId: row.workspaceId,
      userId: row.userId,
      scheduledMessageId: row.id,
    }
    const queueId = await enqueueThreaJob(client, {
      queueName: JobQueues.SCHEDULED_MESSAGE_SEND,
      workspaceId: row.workspaceId,
      payload,
      processAfter: row.scheduledFor,
      generateId: scheduledMessageQueueId,
    })
    await ScheduledMessagesRepository.setQueueMessageId(client, row.workspaceId, row.id, queueId)
    return queueId
  }

  private async assertSchedulingTransportSupported(
    client: PoolClient,
    stream: { id: string; workspaceId: string }
  ): Promise<void> {
    const fresh = await StreamRepository.findById(client, stream.workspaceId, stream.id)
    if (fresh?.e2eEnabled) {
      throw new HttpError("Cannot schedule messages to an end-to-end-encrypted stream", {
        status: 400,
        code: "E2E_STREAM_SCHEDULING_UNSUPPORTED",
      })
    }
  }
}

function clampToFuture(date: Date): Date {
  const minMs = Date.now() + MIN_FUTURE_OFFSET_SECONDS * 1000
  return date.getTime() < minMs ? new Date(minMs) : date
}

const REFERENCE_NODE_TYPES = new Set(["sharedMessage", "quoteReply"])

function referencedMessageId(node: JSONContent): string | null {
  const messageId = node.attrs?.messageId
  return node.type && REFERENCE_NODE_TYPES.has(node.type) && typeof messageId === "string" ? messageId : null
}

function withoutReferencesFrom(contentJson: JSONContent, previous: JSONContent | undefined): JSONContent {
  if (!previous) return contentJson
  const gated = new Set<string>()
  const collect = (node: JSONContent): void => {
    const messageId = referencedMessageId(node)
    if (messageId) gated.add(messageId)
    node.content?.forEach(collect)
  }
  collect(previous)
  const prune = (node: JSONContent): JSONContent => ({
    ...node,
    content: node.content
      ?.filter((child) => {
        const messageId = referencedMessageId(child)
        return !messageId || !gated.has(messageId)
      })
      .map(prune),
  })
  return gated.size === 0 ? contentJson : prune(contentJson)
}

async function scheduledShareConsent(
  client: PoolClient,
  params: {
    workspaceId: string
    userId: string
    streamId: string
    contentJson: JSONContent
    previousContentJson?: JSONContent
    consentedShareSourceIds?: string[]
    confirmedPrivacyWarning?: boolean
  }
): Promise<string[]> {
  await resolveMessageReferences(client, {
    workspaceId: params.workspaceId,
    contentJson: withoutReferencesFrom(params.contentJson, params.previousContentJson),
    previousContentJson: params.previousContentJson,
    targetStreamId: params.streamId,
    canReadSourceStream: async (streamId) =>
      (await checkStreamAccess(client, streamId, params.workspaceId, params.userId)) !== null,
  })
  return ShareService.assertSharesConfirmed({
    contentJson: params.contentJson,
    targetStreamId: params.streamId,
    consentedShareSourceIds: new Set(params.consentedShareSourceIds),
    confirmedPrivacyWarning: params.confirmedPrivacyWarning,
    listAudiences: async (streamIds) =>
      [...(await findReadersWithoutAccess(client, params.workspaceId, { streamId: params.streamId }, streamIds))].map(
        ([streamId, { count }]) => ({ streamId, count })
      ),
  })
}
