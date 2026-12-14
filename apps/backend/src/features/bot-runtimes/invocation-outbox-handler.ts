import type { Pool } from "pg"
import { AuthorTypes, type BotRuntimeNoticeEventPayload } from "@threahq/types"
import type { Querier } from "../../db"
import { parseMarkdown } from "@threahq/prosemirror"
import {
  CursorLock,
  DebounceWithMaxWait,
  ensureListenerFromLatest,
  withOutboxEventScope,
  type ProcessResult,
} from "@threahq/backend-common"
import { parseMessagePayload } from "@threahq/record"
import {
  OutboxRepository,
  type OutboxEvent,
  type OutboxHandler,
  type ReactionOutboxPayload,
  type StreamArchivedOutboxPayload,
  type StreamUnarchivedOutboxPayload,
} from "../../lib/outbox"
import { logger } from "../../lib/logger"
import type { BotRuntimeService } from "./service"
import { EventService } from "../messaging"
import { StreamRepository } from "../streams"

const DEFAULT_CONFIG = {
  batchSize: 100,
  debounceMs: 50,
  maxWaitMs: 200,
  lockDurationMs: 10_000,
  refreshIntervalMs: 5_000,
  maxRetries: 5,
  baseBackoffMs: 1_000,
}

export class BotInvocationOutboxHandler implements OutboxHandler {
  readonly listenerId = "bot-invocations"

  private readonly pool: Pool
  private readonly cursorLock: CursorLock
  private readonly debouncer: DebounceWithMaxWait
  private readonly service: BotRuntimeService
  private readonly eventService: EventService

  constructor(pool: Pool, service: BotRuntimeService, eventService = new EventService(pool)) {
    this.pool = pool
    this.service = service
    this.eventService = eventService
    this.cursorLock = new CursorLock({
      pool,
      listenerId: this.listenerId,
      lockDurationMs: DEFAULT_CONFIG.lockDurationMs,
      refreshIntervalMs: DEFAULT_CONFIG.refreshIntervalMs,
      maxRetries: DEFAULT_CONFIG.maxRetries,
      baseBackoffMs: DEFAULT_CONFIG.baseBackoffMs,
      batchSize: DEFAULT_CONFIG.batchSize,
    })
    this.debouncer = new DebounceWithMaxWait(
      () => this.processEvents(),
      DEFAULT_CONFIG.debounceMs,
      DEFAULT_CONFIG.maxWaitMs,
      (err) => logger.error({ err, listenerId: this.listenerId }, "BotInvocationOutboxHandler debouncer error")
    )
  }

  async ensureListener(): Promise<void> {
    await ensureListenerFromLatest(this.pool, this.listenerId)
    await this.service.repairDeletedSourceSessions()
  }

  handle(): void {
    this.debouncer.trigger()
  }

  private async processEvents(): Promise<void> {
    await this.cursorLock.run(async (cursor, processedIds): Promise<ProcessResult> => {
      const events = await OutboxRepository.fetchAfterId(this.pool, cursor, DEFAULT_CONFIG.batchSize, processedIds)
      if (events.length === 0) return { status: "no_events" }

      const seen: bigint[] = []
      for (const event of events) {
        await withOutboxEventScope(event, () => this.processEvent(event))
        seen.push(event.id)
      }
      return { status: "processed", processedIds: seen }
    })
  }

  private async processEvent(event: OutboxEvent): Promise<void> {
    if (event.eventType === "message:created" || event.eventType === "message:edited") {
      await this.processMessageMutation(event.payload)
    } else if (event.eventType === "message:deleted") {
      await this.processMessageDeleted(event.payload)
    } else if (event.eventType === "reaction:added") {
      await this.processReaction("added", event.payload as ReactionOutboxPayload)
    } else if (event.eventType === "reaction:removed") {
      await this.processReaction("removed", event.payload as ReactionOutboxPayload)
    } else if (event.eventType === "agent_session:started") {
      await this.processAgentSessionStarted(event.payload)
    } else if (event.eventType === "stream:archived") {
      await this.processStreamArchived(event.payload as StreamArchivedOutboxPayload)
    } else if (event.eventType === "stream:unarchived") {
      await this.processStreamUnarchived(event.payload as StreamUnarchivedOutboxPayload)
    }
  }

  private async processStreamArchived(payload: StreamArchivedOutboxPayload): Promise<void> {
    if (!payload?.workspaceId || !payload?.streamId) return
    await this.service.endSessionsForArchivedStream({
      workspaceId: payload.workspaceId,
      streamIds: [payload.streamId, ...(payload.threadStreamIds ?? [])],
    })
  }

  private async processStreamUnarchived(payload: StreamUnarchivedOutboxPayload): Promise<void> {
    if (!payload?.workspaceId || !payload?.streamId) return
    await this.service.restoreSessionsForUnarchivedStream({
      workspaceId: payload.workspaceId,
      streamIds: [payload.streamId, ...(payload.threadStreamIds ?? [])],
    })
  }

  private async processReaction(change: "added" | "removed", payload: ReactionOutboxPayload): Promise<void> {
    if (payload.actorType && payload.actorType !== AuthorTypes.USER) return
    if (await StreamRepository.isSharedCopy(this.pool, payload.workspaceId, payload.streamId)) return
    await this.service.recordReactionChange({
      workspaceId: payload.workspaceId,
      messageId: payload.messageId,
      emoji: payload.emoji,
      reactorId: payload.userId,
      change,
    })
  }

  private async processAgentSessionStarted(payload: unknown): Promise<void> {
    if (!payload || typeof payload !== "object") return
    const value = payload as Record<string, unknown>
    const event = value.event
    if (!event || typeof event !== "object") return
    const eventPayload = (event as Record<string, unknown>).payload
    if (!eventPayload || typeof eventPayload !== "object") return
    const sessionId = (eventPayload as Record<string, unknown>).sessionId
    if (typeof value.workspaceId !== "string" || typeof sessionId !== "string") return
    await this.service.repairDeletedSourceSession({ workspaceId: value.workspaceId, sessionId })
  }

  private async processMessageDeleted(payload: unknown): Promise<void> {
    if (!payload || typeof payload !== "object") return
    const value = payload as Record<string, unknown>
    if (
      typeof value.workspaceId !== "string" ||
      typeof value.streamId !== "string" ||
      typeof value.messageId !== "string"
    ) {
      return
    }
    await this.reconcileMessage(value.workspaceId, value.streamId, value.messageId)
  }

  private async processMessageMutation(payload: unknown): Promise<void> {
    const message = parseMessagePayload(payload)
    if (!message?.event.actorId) return
    await this.reconcileMessage(message.workspaceId, message.streamId, message.event.payload.messageId)
  }

  private async reconcileMessage(workspaceId: string, streamId: string, sourceMessageId: string): Promise<void> {
    if (await StreamRepository.isSharedCopy(this.pool, workspaceId, streamId)) return
    const notices = await this.service.reconcileInvocationSource({ workspaceId, sourceMessageId })
    for (const notice of notices) {
      await postBotRuntimeNotice(
        { db: this.pool, eventService: this.eventService },
        {
          workspaceId,
          botId: notice.botId,
          streamId: notice.streamId,
          recipientUserId: notice.recipientUserId,
          contentMarkdown: notice.contentMarkdown,
          clientMessageId: `bot-runtime-unlinked:${notice.rootStreamId}:${sourceMessageId}`,
          notice: "missing_session_link",
          detail: null,
        }
      )
    }
  }
}

export async function postBotRuntimeNotice(
  deps: { db: Querier; eventService: Pick<EventService, "createGeneratedMessage"> },
  params: {
    workspaceId: string
    botId: string
    streamId: string
    recipientUserId: string
    contentMarkdown: string
    clientMessageId: string
    notice: BotRuntimeNoticeEventPayload["notice"]
    detail: string | null
  }
): Promise<void> {
  try {
    await deps.eventService.createGeneratedMessage(
      { kind: "bot", botId: params.botId },
      {
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        authorId: AuthorTypes.SYSTEM,
        authorType: AuthorTypes.SYSTEM,
        contentJson: parseMarkdown(params.contentMarkdown),
        contentMarkdown: params.contentMarkdown,
        clientMessageId: params.clientMessageId,
        metadata: { "bot_runtime.notice": params.notice },
      }
    )
  } catch (error) {
    const denial = error as { code?: string }
    if (denial.code === "STREAM_READ_ONLY" || denial.code === "STREAM_NOT_FOUND") return
    if (denial.code !== "E2E_STREAM_REQUIRES_CIPHERTEXT") throw error
    await OutboxRepository.insert(deps.db, "bot_runtime:notice", {
      workspaceId: params.workspaceId,
      targetUserId: params.recipientUserId,
      streamId: params.streamId,
      botId: params.botId,
      notice: params.notice,
      detail: params.detail,
    })
  }
}
