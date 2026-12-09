import type { Pool } from "pg"
import { SavedStatuses, type SavedStatus, type SavedMessageView } from "@threahq/types"
import { withTransaction } from "../../db"
import { HttpError } from "../../lib/errors"
import "../workspaces"
import { OutboxRepository } from "../../lib/outbox"
import { StreamRepository, listAccessibleStreamIds, type Stream } from "../streams"
import { MessageRepository } from "../messaging"
import { ConversationRepository, settleMessagesOnEngagement } from "@threahq/memory"
import { E2eStreamsRepository } from "../e2e-streams"
import { reminderQueueId } from "../../lib/id"
import { QueueRepository } from "@threahq/backend-common"
import { JobQueues, enqueueThreaJob, type SavedReminderFireJobData } from "../../lib/queue"
import { SavedMessagesRepository, type SavedMessage } from "./repository"
import { resolveSavedView } from "./view"

interface SavedMessagesServiceDeps {
  pool: Pool
}

export interface FiredReminderSource {
  savedId: string
  messageId: string | null
  streamId: string | null
  conversationId: string | null
  title: string | null
  streamName: string | null
  contentMarkdown: string | null
  unavailableReason: SavedMessageView["unavailableReason"]
  e2eRooted: boolean
}

export interface SaveParams {
  workspaceId: string
  userId: string
  messageId: string
  conversationId?: string
  remindAt: Date | null
}

export interface CreateStandaloneParams {
  workspaceId: string
  userId: string
  title: string
  note: string | null
  remindAt: Date | null
}

export interface UpdateContentParams {
  workspaceId: string
  userId: string
  savedId: string
  title?: string
  note?: string | null
}

export interface UpdateStatusParams {
  workspaceId: string
  userId: string
  savedId: string
  status: SavedStatus
}

export interface UpdateReminderParams {
  workspaceId: string
  userId: string
  savedId: string
  remindAt: Date | null
}

export interface ListParams {
  workspaceId: string
  userId: string
  status: SavedStatus
  limit?: number
  cursor?: string
}

export class SavedMessagesService {
  private readonly pool: Pool

  constructor(deps: SavedMessagesServiceDeps) {
    this.pool = deps.pool
  }

  async save(params: SaveParams): Promise<SavedMessageView> {
    const clampedRemindAt = clampRemindAt(params.remindAt)

    return withTransaction(this.pool, async (client) => {
      const message = await MessageRepository.findById(client, params.workspaceId, params.messageId)
      if (!message || message.deletedAt !== null) {
        throw new HttpError("Message not found", { status: 404, code: "MESSAGE_NOT_FOUND" })
      }

      const stream = await StreamRepository.findById(client, params.workspaceId, message.streamId)
      if (!stream) {
        throw new HttpError("Message not found", { status: 404, code: "MESSAGE_NOT_FOUND" })
      }

      await ensureStreamAccess(client, params.workspaceId, stream, params.userId)
      const accessStreamId = stream.rootStreamId ?? stream.id

      const conversationId = await resolveConversationOrigin(client, {
        workspaceId: params.workspaceId,
        conversationId: params.conversationId,
        accessStreamId,
      })

      const upsert = await SavedMessagesRepository.upsert(client, {
        workspaceId: params.workspaceId,
        userId: params.userId,
        messageId: params.messageId,
        streamId: message.streamId,
        conversationId,
        remindAt: clampedRemindAt,
      })

      if (upsert.previousReminderQueueMessageId) {
        await QueueRepository.cancelById(client, upsert.previousReminderQueueMessageId)
      }
      const finalRow = clampedRemindAt
        ? await enqueueReminder(client, {
            saved: upsert.saved,
            remindAt: clampedRemindAt,
          })
        : upsert.saved

      await settleMessagesOnEngagement(client, params.workspaceId, [params.messageId])

      const [view] = await resolveSavedView(client, params.workspaceId, params.userId, [finalRow])

      await OutboxRepository.insert(client, "saved:upserted", {
        workspaceId: params.workspaceId,
        targetUserId: params.userId,
        saved: view!,
      })

      return view!
    })
  }

  async createStandalone(params: CreateStandaloneParams): Promise<SavedMessageView> {
    const clampedRemindAt = clampRemindAt(params.remindAt)

    return withTransaction(this.pool, async (client) => {
      const inserted = await SavedMessagesRepository.insertStandalone(client, {
        workspaceId: params.workspaceId,
        userId: params.userId,
        title: params.title,
        note: params.note,
        remindAt: clampedRemindAt,
      })

      const finalRow = clampedRemindAt
        ? await enqueueReminder(client, { saved: inserted, remindAt: clampedRemindAt })
        : inserted

      const [view] = await resolveSavedView(client, params.workspaceId, params.userId, [finalRow])

      await OutboxRepository.insert(client, "saved:upserted", {
        workspaceId: params.workspaceId,
        targetUserId: params.userId,
        saved: view!,
      })

      return view!
    })
  }

  async updateContent(params: UpdateContentParams): Promise<SavedMessageView> {
    return withTransaction(this.pool, async (client) => {
      const updated = await SavedMessagesRepository.updateContent(
        client,
        params.workspaceId,
        params.userId,
        params.savedId,
        { title: params.title, note: params.note }
      )
      if (!updated) {
        throw new HttpError("Saved item not found", { status: 404, code: "SAVED_NOT_FOUND" })
      }

      const [view] = await resolveSavedView(client, params.workspaceId, params.userId, [updated])

      await OutboxRepository.insert(client, "saved:upserted", {
        workspaceId: params.workspaceId,
        targetUserId: params.userId,
        saved: view!,
      })

      return view!
    })
  }

  async updateStatus(params: UpdateStatusParams): Promise<SavedMessageView> {
    return withTransaction(this.pool, async (client) => {
      const existing = await SavedMessagesRepository.findById(client, params.workspaceId, params.userId, params.savedId)
      if (!existing) {
        throw new HttpError("Saved item not found", { status: 404, code: "SAVED_NOT_FOUND" })
      }

      const updated = await SavedMessagesRepository.updateStatus(
        client,
        params.workspaceId,
        params.userId,
        params.savedId,
        params.status
      )
      if (!updated) {
        throw new HttpError("Saved item not found", { status: 404, code: "SAVED_NOT_FOUND" })
      }

      if (params.status !== SavedStatuses.SAVED && existing.reminderQueueMessageId) {
        await QueueRepository.cancelById(client, existing.reminderQueueMessageId)
      }

      const [view] = await resolveSavedView(client, params.workspaceId, params.userId, [updated])

      await OutboxRepository.insert(client, "saved:upserted", {
        workspaceId: params.workspaceId,
        targetUserId: params.userId,
        saved: view!,
      })

      return view!
    })
  }

  async updateReminder(params: UpdateReminderParams): Promise<SavedMessageView> {
    const clampedRemindAt = clampRemindAt(params.remindAt)

    return withTransaction(this.pool, async (client) => {
      const existing = await SavedMessagesRepository.findById(client, params.workspaceId, params.userId, params.savedId)
      if (!existing) {
        throw new HttpError("Saved item not found", { status: 404, code: "SAVED_NOT_FOUND" })
      }
      if (existing.status !== SavedStatuses.SAVED) {
        throw new HttpError("Reminder can only be set on active saved items", {
          status: 409,
          code: "SAVED_NOT_ACTIVE",
        })
      }

      if (existing.reminderQueueMessageId) {
        await QueueRepository.cancelById(client, existing.reminderQueueMessageId)
      }
      const updated = await SavedMessagesRepository.updateReminder(
        client,
        params.workspaceId,
        params.userId,
        params.savedId,
        { remindAt: clampedRemindAt, queueMessageId: null }
      )
      if (!updated) {
        throw new HttpError("Saved item not found", { status: 404, code: "SAVED_NOT_FOUND" })
      }

      const finalRow = clampedRemindAt
        ? await enqueueReminder(client, { saved: updated, remindAt: clampedRemindAt })
        : updated

      const [view] = await resolveSavedView(client, params.workspaceId, params.userId, [finalRow])

      await OutboxRepository.insert(client, "saved:upserted", {
        workspaceId: params.workspaceId,
        targetUserId: params.userId,
        saved: view!,
      })

      return view!
    })
  }

  async delete(params: { workspaceId: string; userId: string; savedId: string }): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const existing = await SavedMessagesRepository.findById(client, params.workspaceId, params.userId, params.savedId)
      if (!existing) {
        throw new HttpError("Saved item not found", { status: 404, code: "SAVED_NOT_FOUND" })
      }

      if (existing.reminderQueueMessageId) {
        await QueueRepository.cancelById(client, existing.reminderQueueMessageId)
      }

      const deleted = await SavedMessagesRepository.delete(client, params.workspaceId, params.userId, params.savedId)
      if (!deleted) return

      await OutboxRepository.insert(client, "saved:deleted", {
        workspaceId: params.workspaceId,
        targetUserId: params.userId,
        savedId: params.savedId,
        messageId: existing.messageId,
      })
    })
  }

  async markReminderFired(params: {
    workspaceId: string
    userId: string
    savedId: string
  }): Promise<{ fired: boolean }> {
    return withTransaction(this.pool, async (client) => {
      const row = await SavedMessagesRepository.findById(client, params.workspaceId, params.userId, params.savedId)
      if (!row || row.status !== SavedStatuses.SAVED || row.reminderSentAt !== null) {
        return { fired: false }
      }

      const now = new Date()
      const updated = await SavedMessagesRepository.markReminderSent(client, params.workspaceId, params.savedId, now)
      if (!updated) return { fired: false }

      const [view] = await resolveSavedView(client, params.workspaceId, params.userId, [updated])

      await OutboxRepository.insert(client, "saved_reminder:fired", {
        workspaceId: params.workspaceId,
        targetUserId: params.userId,
        savedId: row.id,
        messageId: row.messageId,
        streamId: row.streamId,
        saved: view!,
        reminderGeneration: updated.reminderGeneration,
      })

      return { fired: true }
    })
  }

  async resolveFiredReminder(params: {
    workspaceId: string
    userId: string
    savedId: string
    reminderGeneration: number
  }): Promise<FiredReminderSource | null> {
    const row = await SavedMessagesRepository.findById(this.pool, params.workspaceId, params.userId, params.savedId)
    if (
      !row ||
      row.reminderGeneration !== params.reminderGeneration ||
      row.status !== SavedStatuses.SAVED ||
      row.reminderSentAt === null
    ) {
      return null
    }
    const [view] = await resolveSavedView(this.pool, params.workspaceId, params.userId, [row])
    const e2eRooted = row.streamId
      ? (
          await E2eStreamsRepository.excludeE2eRootedStreamIds(this.pool, [
            { workspaceId: params.workspaceId, streamId: row.streamId },
          ])
        ).length === 0
      : false
    return {
      savedId: row.id,
      messageId: row.messageId,
      streamId: row.streamId,
      conversationId: row.conversationId,
      title: row.title,
      streamName: view!.message?.streamName ?? null,
      contentMarkdown: view!.message?.contentMarkdown ?? null,
      unavailableReason: view!.unavailableReason,
      e2eRooted,
    }
  }

  async list(params: ListParams): Promise<{ saved: SavedMessageView[]; nextCursor: string | null }> {
    const limit = params.limit ?? 50
    const rows = await SavedMessagesRepository.listByUser(this.pool, params.workspaceId, params.userId, {
      status: params.status,
      limit: limit + 1,
      cursor: params.cursor,
    })

    const hasMore = rows.length > limit
    const pageRows = hasMore ? rows.slice(0, limit) : rows
    const nextCursor = hasMore ? (pageRows[pageRows.length - 1]?.id ?? null) : null

    const saved = await resolveSavedView(this.pool, params.workspaceId, params.userId, pageRows)
    return { saved, nextCursor }
  }

  async findByMessageId(params: {
    workspaceId: string
    userId: string
    messageId: string
  }): Promise<SavedMessage | null> {
    return SavedMessagesRepository.findByMessageId(this.pool, params.workspaceId, params.userId, params.messageId)
  }
}

async function enqueueReminder(
  client: import("pg").PoolClient,
  params: { saved: SavedMessage; remindAt: Date }
): Promise<SavedMessage> {
  const payload: SavedReminderFireJobData = {
    workspaceId: params.saved.workspaceId,
    userId: params.saved.userId,
    savedMessageId: params.saved.id,
  }
  const queueMessageId = await enqueueThreaJob(client, {
    queueName: JobQueues.SAVED_REMINDER_FIRE,
    workspaceId: params.saved.workspaceId,
    payload,
    processAfter: params.remindAt,
    generateId: reminderQueueId,
  })

  const updated = await SavedMessagesRepository.updateReminder(
    client,
    params.saved.workspaceId,
    params.saved.userId,
    params.saved.id,
    { remindAt: params.remindAt, queueMessageId }
  )
  return updated ?? params.saved
}

async function resolveConversationOrigin(
  client: import("pg").PoolClient,
  params: { workspaceId: string; conversationId: string | undefined; accessStreamId: string }
): Promise<string | null> {
  if (!params.conversationId) return null
  const [conversation] = await ConversationRepository.findByIds(client, params.workspaceId, [params.conversationId])
  if (!conversation) return null
  const conversationStream = await StreamRepository.findById(client, conversation.workspaceId, conversation.streamId)
  const conversationRoot = conversationStream?.rootStreamId ?? conversation.streamId
  if (conversationRoot !== params.accessStreamId) return null
  return conversation.id
}

function clampRemindAt(remindAt: Date | null): Date | null {
  if (!remindAt) return null
  const now = new Date()
  return remindAt.getTime() < now.getTime() ? now : remindAt
}

async function ensureStreamAccess(
  client: import("pg").PoolClient,
  workspaceId: string,
  stream: Stream,
  userId: string
): Promise<void> {
  const accessible = await listAccessibleStreamIds(client, workspaceId, userId, [stream.id])
  if (accessible.has(stream.id)) return

  if (stream.rootStreamId && !(await StreamRepository.findById(client, workspaceId, stream.rootStreamId))) {
    throw new HttpError("Message not found", { status: 404, code: "MESSAGE_NOT_FOUND" })
  }
  throw new HttpError("Forbidden", { status: 403, code: "FORBIDDEN" })
}
