import type { Pool } from "pg"
import {
  OutboxRepository,
  type ReactionOutboxPayload,
  type SavedReminderFiredOutboxPayload,
  type StreamMemberAddedOutboxPayload,
} from "../../lib/outbox"
import { parseMessagePayload } from "@threahq/record"
import { AuthorTypes } from "@threahq/types"
import { logger } from "../../lib/logger"
import { CursorLock, ensureListenerFromLatest, DebounceWithMaxWait, type ProcessResult } from "@threahq/backend-common"
import type { OutboxHandler } from "../../lib/outbox"
import type { ActivityService } from "./service"
import { ActivityRepository, type Activity } from "./repository"
import { insertActivityCreatedEvents } from "./publish"
import { withTransaction } from "../../db"
import { E2eStreamsRepository } from "../e2e-streams"
import { truncateCodePoints } from "../../lib/truncate"

const DEFAULT_CONFIG = {
  batchSize: 100,
  debounceMs: 50,
  maxWaitMs: 200,
  lockDurationMs: 10_000,
  refreshIntervalMs: 5_000,
  maxRetries: 5,
  baseBackoffMs: 1_000,
}

export class ActivityFeedHandler implements OutboxHandler {
  readonly listenerId = "activity-feed"

  private readonly db: Pool
  private readonly activityService: ActivityService
  private readonly cursorLock: CursorLock
  private readonly debouncer: DebounceWithMaxWait
  private readonly batchSize: number

  constructor(db: Pool, activityService: ActivityService) {
    this.db = db
    this.activityService = activityService
    this.batchSize = DEFAULT_CONFIG.batchSize

    this.cursorLock = new CursorLock({
      pool: db,
      listenerId: this.listenerId,
      lockDurationMs: DEFAULT_CONFIG.lockDurationMs,
      refreshIntervalMs: DEFAULT_CONFIG.refreshIntervalMs,
      maxRetries: DEFAULT_CONFIG.maxRetries,
      baseBackoffMs: DEFAULT_CONFIG.baseBackoffMs,
      batchSize: this.batchSize,
    })

    this.debouncer = new DebounceWithMaxWait(
      () => this.processEvents(),
      DEFAULT_CONFIG.debounceMs,
      DEFAULT_CONFIG.maxWaitMs,
      (err) => logger.error({ err, listenerId: this.listenerId }, "ActivityFeedHandler debouncer error")
    )
  }

  async ensureListener(): Promise<void> {
    await ensureListenerFromLatest(this.db, this.listenerId)
  }

  handle(): void {
    this.debouncer.trigger()
  }

  private async processEvents(): Promise<void> {
    await this.cursorLock.run(async (cursor, processedIds): Promise<ProcessResult> => {
      const events = await OutboxRepository.fetchAfterId(this.db, cursor, this.batchSize, processedIds)

      if (events.length === 0) {
        return { status: "no_events" }
      }

      const seen: bigint[] = []

      try {
        for (const event of events) {
          if (event.eventType === "message:created") {
            const activities = await this.processMessageCreated(event)
            await this.publishActivityCreated(activities)
          } else if (event.eventType === "reaction:added") {
            const activities = await this.processReactionAdded(event)
            await this.publishActivityCreated(activities)
          } else if (event.eventType === "reaction:removed") {
            await this.processReactionRemoved(event)
          } else if (event.eventType === "saved_reminder:fired") {
            const activities = await this.processSavedReminderFired(event)
            await this.publishActivityCreated(activities)
          } else if (event.eventType === "stream:member_added") {
            const activities = await this.processMemberAdded(event)
            await this.publishActivityCreated(activities)
          }

          seen.push(event.id)
        }

        return { status: "processed", processedIds: seen }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))

        if (seen.length > 0) {
          return { status: "error", error, processedIds: seen }
        }

        return { status: "error", error }
      }
    })
  }

  private async processMessageCreated(event: { id: bigint; payload: unknown }): Promise<Activity[]> {
    const payload = parseMessagePayload(event.payload)
    if (!payload) {
      logger.debug({ eventId: event.id.toString() }, "ActivityFeedHandler: malformed message event, skipping")
      return []
    }

    const { streamId, workspaceId, event: messageEvent } = payload

    if (await E2eStreamsRepository.isE2eStream(this.db, workspaceId, streamId)) return []

    if (messageEvent.actorType === AuthorTypes.SYSTEM) return []
    if (!messageEvent.actorId) return []

    const common = {
      workspaceId,
      streamId,
      messageId: messageEvent.payload.messageId,
      actorId: messageEvent.actorId,
      actorType: messageEvent.actorType,
      contentMarkdown: messageEvent.payload.contentMarkdown,
      contentJson: messageEvent.payload.contentJson,
    }

    const mentionActivities = await this.activityService.processMessageMentions(common)
    const mentionedUserIds = new Set(mentionActivities.map((a) => a.userId))

    const notificationActivities = await this.activityService.processMessageNotifications({
      ...common,
      excludeUserIds: mentionedUserIds,
    })

    const selfActivity = await this.activityService.processSelfMessageActivity(common)

    const all: Activity[] = [...mentionActivities, ...notificationActivities]
    if (selfActivity) all.push(selfActivity)
    return all
  }

  private async processReactionAdded(event: { id: bigint; payload: unknown }): Promise<Activity[]> {
    const payload = event.payload as ReactionOutboxPayload
    if (
      !payload ||
      typeof payload.workspaceId !== "string" ||
      typeof payload.streamId !== "string" ||
      typeof payload.messageId !== "string" ||
      typeof payload.userId !== "string" ||
      typeof payload.emoji !== "string"
    ) {
      logger.debug({ eventId: event.id.toString() }, "ActivityFeedHandler: malformed reaction:added event, skipping")
      return []
    }

    if (await E2eStreamsRepository.isE2eStream(this.db, payload.workspaceId, payload.streamId)) {
      return []
    }

    return this.activityService.processReactionAdded({
      workspaceId: payload.workspaceId,
      streamId: payload.streamId,
      messageId: payload.messageId,
      emoji: payload.emoji,
      actorId: payload.userId,
      actorType: payload.actorType ?? AuthorTypes.USER,
    })
  }

  private async processSavedReminderFired(event: { id: bigint; payload: unknown }): Promise<Activity[]> {
    const payload = event.payload as SavedReminderFiredOutboxPayload
    if (
      !payload ||
      typeof payload.workspaceId !== "string" ||
      typeof payload.targetUserId !== "string" ||
      typeof payload.savedId !== "string" ||
      payload.messageId === undefined ||
      payload.streamId === undefined
    ) {
      logger.debug(
        { eventId: event.id.toString() },
        "ActivityFeedHandler: malformed saved_reminder:fired event, skipping"
      )
      return []
    }
    if (payload.streamId && (await E2eStreamsRepository.isE2eStream(this.db, payload.workspaceId, payload.streamId))) {
      return []
    }

    const markdown = payload.saved?.message?.contentMarkdown
    const contentPreview = markdown != null ? truncateCodePoints(markdown, 200) : (payload.saved?.title ?? null)
    const streamName = payload.saved?.message?.streamName ?? null
    return this.activityService.processSavedReminderFired({
      workspaceId: payload.workspaceId,
      userId: payload.targetUserId,
      savedId: payload.savedId,
      streamId: payload.streamId,
      messageId: payload.messageId,
      conversationId: payload.saved?.conversationId ?? null,
      contentPreview,
      streamName,
    })
  }

  private async processMemberAdded(event: { id: bigint; payload: unknown }): Promise<Activity[]> {
    const payload = event.payload as StreamMemberAddedOutboxPayload
    if (
      !payload ||
      typeof payload.workspaceId !== "string" ||
      typeof payload.streamId !== "string" ||
      typeof payload.memberId !== "string" ||
      !payload.event
    ) {
      logger.debug(
        { eventId: event.id.toString() },
        "ActivityFeedHandler: malformed stream:member_added event, skipping"
      )
      return []
    }

    if (await E2eStreamsRepository.isE2eStream(this.db, payload.workspaceId, payload.streamId)) {
      return []
    }

    return this.activityService.processMemberAdded({
      workspaceId: payload.workspaceId,
      streamId: payload.streamId,
      memberId: payload.memberId,
      event: payload.event,
    })
  }

  private async processReactionRemoved(event: { id: bigint; payload: unknown }): Promise<void> {
    const payload = event.payload as ReactionOutboxPayload
    if (
      !payload ||
      typeof payload.workspaceId !== "string" ||
      typeof payload.messageId !== "string" ||
      typeof payload.userId !== "string" ||
      typeof payload.emoji !== "string"
    ) {
      logger.debug({ eventId: event.id.toString() }, "ActivityFeedHandler: malformed reaction:removed event, skipping")
      return
    }

    if (await E2eStreamsRepository.isE2eStream(this.db, payload.workspaceId, payload.streamId)) {
      return
    }

    await this.activityService.processReactionRemoved({
      workspaceId: payload.workspaceId,
      messageId: payload.messageId,
      actorId: payload.userId,
      emoji: payload.emoji,
    })
  }

  private async publishActivityCreated(activities: Activity[]): Promise<void> {
    const emittable = activities.filter((activity) => activity.isSelf || activity.readAt === null)
    if (emittable.length === 0) return

    await withTransaction(this.db, async (client) => {
      const byWorkspace = new Map<string, Activity[]>()
      for (const activity of emittable) {
        const group = byWorkspace.get(activity.workspaceId) ?? []
        group.push(activity)
        byWorkspace.set(activity.workspaceId, group)
      }

      for (const [workspaceId, group] of byWorkspace) {
        const stillUnread = await ActivityRepository.findStillUnreadIds(
          client,
          workspaceId,
          group.map((a) => a.id)
        )
        const publishable = group.filter((a) => a.isSelf || stillUnread.has(a.id))
        if (publishable.length === 0) continue

        await insertActivityCreatedEvents(client, publishable)
      }
    })
  }
}
