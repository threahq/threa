import type { Pool } from "pg"
import { AuthorTypes, StreamTypes, TitleSources } from "@threahq/types"
import { logger } from "../../lib/logger"
import { DebouncedOutboxHandler, type DebouncedOutboxHandlerConfig } from "@threahq/backend-common"
import { parseMessagePayload } from "@threahq/record"
import { isOutboxEventType } from "../../lib/outbox"
import type { OutboxEvent } from "../../lib/outbox"
import { JobQueues, type ThreaQueueManager } from "../../lib/queue"
import { ConversationRepository } from "../conversations"
import { E2eStreamsRepository } from "../e2e-streams"
import { StreamRepository } from "../streams"
import { MessageRepository } from "../messaging"
import { DYNAMIC_NAMING_QUIET_MS } from "./config"
import { countDocBlocks, isNameableDocStream } from "./doc-target"
import { getNamingEligibility, namingProgressOf } from "./policy"
import { DynamicNamingStateRepository } from "./state-repository"
import type { DynamicNamingService } from "./service"
import type { DynamicNamingJobScheduler, DynamicNamingTargetKind } from "./types"

export class QueueDynamicNamingScheduler implements DynamicNamingJobScheduler {
  constructor(private readonly queue: ThreaQueueManager) {}

  async schedule(
    data: { workspaceId: string; targetKind: DynamicNamingTargetKind; targetId: string },
    processAfter?: Date
  ): Promise<void> {
    await this.queue.send(JobQueues.DYNAMIC_NAMING_EVALUATE, data, { processAfter })
  }
}

/**
 * Dynamic naming is user-initiated, so a bot-authored message resolves no
 * initiating user and the automatic triggers (assigned, reassigned, structural)
 * skip at `debug`: in a workspace where agents post, that is the ordinary case
 * and not a fault. `dynamic_naming:requested` keeps its warn — someone asked
 * for a rename by hand and got nothing back.
 */
export class DynamicNamingOutboxHandler extends DebouncedOutboxHandler<OutboxEvent> {
  constructor(
    pool: Pool,
    private readonly scheduler: DynamicNamingJobScheduler,
    private readonly lifecycle?: Pick<DynamicNamingService, "recordStructuralEvent">,
    config?: DebouncedOutboxHandlerConfig
  ) {
    super(pool, { listenerId: "dynamic-naming", ...config })
  }

  protected async processBatch(events: OutboxEvent[]): Promise<bigint[]> {
    const requested = new Map<string, OutboxEvent>()
    const ordinary = new Map<string, OutboxEvent>()
    const structural = new Map<
      string,
      {
        ref: { workspaceId: string; targetKind: "conversation"; targetId: string }
        eventId: bigint
        messageId: string
        initiatingUserId?: string
      }
    >()
    for (const event of events) {
      if (isOutboxEventType(event, "dynamic_naming:requested")) {
        requested.set(`${event.payload.workspaceId}:${event.payload.targetKind}:${event.payload.targetId}`, event)
      } else if (isOutboxEventType(event, "conversation:message_reassigned")) {
        for (const targetId of [event.payload.fromConversationId, event.payload.toConversationId]) {
          const key = `${event.payload.workspaceId}:conversation:${targetId}`
          const previous = structural.get(key)
          if (!previous || event.id > previous.eventId) {
            structural.set(key, {
              ref: { workspaceId: event.payload.workspaceId, targetKind: "conversation", targetId },
              eventId: event.id,
              messageId: event.payload.messageId,
              initiatingUserId: event.payload.initiatingUserId,
            })
          }
        }
      } else if (isOutboxEventType(event, "conversation:message_assigned")) {
        if (event.payload.isPrimary) {
          ordinary.set(`${event.payload.workspaceId}:conversation:${event.payload.conversationId}`, event)
        }
      } else if (event.eventType === "message:created") {
        const payload = parseMessagePayload(event.payload)
        if (payload) ordinary.set(`${payload.workspaceId}:stream:${payload.streamId}`, event)
      } else if (isOutboxEventType(event, "doc:updated")) {
        if (event.payload.actorType === AuthorTypes.USER) {
          ordinary.set(`${event.payload.workspaceId}:doc:${event.payload.streamId}`, event)
        }
      }
    }
    for (const event of requested.values()) await this.processEvent(event)
    for (const event of ordinary.values()) await this.processEvent(event)
    if (this.lifecycle) {
      await Promise.all(
        [...structural.values()].map(async ({ ref, eventId, messageId, initiatingUserId }) => {
          const authorityUserId = await this.resolveInitiatingUserId(ref.workspaceId, messageId, initiatingUserId)
          if (!authorityUserId) {
            logger.debug(
              { workspaceId: ref.workspaceId, targetKind: ref.targetKind, targetId: ref.targetId, messageId },
              "Skipping dynamic naming structural event: no initiating user could be resolved"
            )
            return false
          }
          return this.lifecycle!.recordStructuralEvent(
            { ...ref, initiatingUserId: authorityUserId },
            eventId.toString()
          )
        })
      )
    }
    return events.map((event) => event.id)
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (isOutboxEventType(event, "dynamic_naming:requested")) {
      if (event.payload.deferred) return
      if (!event.payload.initiatingUserId) {
        logger.warn(
          {
            workspaceId: event.payload.workspaceId,
            targetKind: event.payload.targetKind,
            targetId: event.payload.targetId,
          },
          "Skipping requested dynamic naming: no initiating user could be resolved"
        )
        return
      }
      await this.scheduler.schedule({
        workspaceId: event.payload.workspaceId,
        targetKind: event.payload.targetKind,
        targetId: event.payload.targetId,
        initiatingUserId: event.payload.initiatingUserId,
      })
      return
    }
    if (isOutboxEventType(event, "conversation:message_assigned")) {
      const payload = event.payload
      if (!payload.isPrimary || !(await this.isEligibleConversation(payload.workspaceId, payload.conversationId)))
        return
      const initiatingUserId = await this.resolveInitiatingUserId(
        payload.workspaceId,
        payload.messageId,
        payload.initiatingUserId
      )
      if (!initiatingUserId) {
        logger.debug(
          {
            workspaceId: payload.workspaceId,
            targetKind: "conversation",
            conversationId: payload.conversationId,
            messageId: payload.messageId,
          },
          "Skipping dynamic naming for assigned message: no initiating user could be resolved"
        )
        return
      }
      await this.scheduler.schedule(
        {
          workspaceId: payload.workspaceId,
          targetKind: "conversation",
          targetId: payload.conversationId,
          initiatingUserId,
        },
        new Date(event.createdAt.getTime() + DYNAMIC_NAMING_QUIET_MS)
      )
      return
    }
    if (isOutboxEventType(event, "conversation:message_reassigned")) {
      if (!this.lifecycle) return
      const payload = event.payload
      const initiatingUserId = await this.resolveInitiatingUserId(
        payload.workspaceId,
        payload.messageId,
        payload.initiatingUserId
      )
      if (!initiatingUserId) {
        logger.debug(
          {
            workspaceId: payload.workspaceId,
            targetKind: "conversation",
            fromConversationId: payload.fromConversationId,
            toConversationId: payload.toConversationId,
            messageId: payload.messageId,
          },
          "Skipping dynamic naming for reassigned message: no initiating user could be resolved"
        )
        return
      }
      await Promise.all([
        this.lifecycle.recordStructuralEvent(
          {
            workspaceId: payload.workspaceId,
            targetKind: "conversation",
            targetId: payload.fromConversationId,
            initiatingUserId,
          },
          event.id.toString()
        ),
        this.lifecycle.recordStructuralEvent(
          {
            workspaceId: payload.workspaceId,
            targetKind: "conversation",
            targetId: payload.toConversationId,
            initiatingUserId,
          },
          event.id.toString()
        ),
      ])
      return
    }
    if (isOutboxEventType(event, "doc:updated")) {
      const payload = event.payload
      if (payload.actorType !== AuthorTypes.USER || !payload.actorId) return
      if (!(await this.isNameableDoc(payload.workspaceId, payload.streamId))) return
      await this.scheduler.schedule(
        {
          workspaceId: payload.workspaceId,
          targetKind: "doc",
          targetId: payload.streamId,
          initiatingUserId: payload.actorId,
        },
        new Date(event.createdAt.getTime() + DYNAMIC_NAMING_QUIET_MS)
      )
      return
    }
    if (event.eventType !== "message:created") return
    const payload = parseMessagePayload(event.payload)
    if (!payload || payload.event.actorType !== AuthorTypes.USER || !payload.event.actorId) return

    const stream = await StreamRepository.findById(this.db, payload.workspaceId, payload.streamId)
    // A shared copy takes its name from the host workspace.
    if (!stream || stream.archivedAt || stream.originWorkspaceId) return
    if (
      stream.type !== StreamTypes.SCRATCHPAD &&
      stream.type !== StreamTypes.THREAD &&
      stream.type !== StreamTypes.ASIDE
    )
      return
    if (await E2eStreamsRepository.isE2eStream(this.db, payload.workspaceId, payload.streamId)) return
    const source = stream.displayNameSource ?? (stream.displayName ? TitleSources.LEGACY : null)
    if (source !== null && source !== TitleSources.GENERATED) return
    const state = await DynamicNamingStateRepository.find(this.db, payload.workspaceId, "stream", payload.streamId)
    if (state?.completedAt && state.structureVersion <= state.lastEvaluatedStructureVersion) return

    await this.scheduler.schedule(
      {
        workspaceId: payload.workspaceId,
        targetKind: "stream",
        targetId: payload.streamId,
        initiatingUserId: payload.event.actorId,
      },
      new Date(event.createdAt.getTime() + DYNAMIC_NAMING_QUIET_MS)
    )
  }

  private async resolveInitiatingUserId(
    workspaceId: string,
    messageId: string,
    explicitUserId?: string
  ): Promise<string | null> {
    if (explicitUserId) return explicitUserId
    const message = await MessageRepository.findById(this.db, workspaceId, messageId)
    return message?.authorType === AuthorTypes.USER ? message.authorId : null
  }

  /**
   * A doc flushes every few seconds while someone types and its block count rarely
   * moves, so the checkpoint test runs here, before a job can lock the host chain.
   */
  private async isNameableDoc(workspaceId: string, streamId: string): Promise<boolean> {
    const doc = await StreamRepository.findById(this.db, workspaceId, streamId)
    if (!isNameableDocStream(doc)) return false
    const state = await DynamicNamingStateRepository.find(this.db, workspaceId, "doc", streamId)
    if (!state) return true
    return getNamingEligibility(namingProgressOf(state), await countDocBlocks(this.db, workspaceId, streamId)).eligible
  }

  private async isEligibleConversation(workspaceId: string, conversationId: string): Promise<boolean> {
    const conversation = await ConversationRepository.findById(this.db, workspaceId, conversationId)
    if (!conversation) return false
    const stream = await StreamRepository.findById(this.db, workspaceId, conversation.streamId)
    if (!stream) return false
    if (stream.type === StreamTypes.SCRATCHPAD || stream.type === StreamTypes.ASIDE) return false
    if (await E2eStreamsRepository.isE2eStream(this.db, workspaceId, conversation.streamId)) return false
    const source = conversation.topicSummarySource ?? (conversation.topicSummary ? TitleSources.LEGACY : null)
    if (source !== null && source !== TitleSources.GENERATED) return false
    const state = await DynamicNamingStateRepository.find(this.db, workspaceId, "conversation", conversationId)
    return !state?.completedAt || state.structureVersion > state.lastEvaluatedStructureVersion
  }
}
