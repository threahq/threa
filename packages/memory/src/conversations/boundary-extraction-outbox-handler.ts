import type { Pool } from "pg"
import {
  DebouncedOutboxHandler,
  queueId,
  withTransaction,
  type DebouncedOutboxHandlerConfig,
  type OutboxEvent,
} from "@threahq/backend-common"
import { parseMessagePayload } from "@threahq/record"
import { logger } from "@threahq/backend-common"
import { MemoryJobQueues as JobQueues, type MemoryJobSender } from "../jobs"
import type { StreamGate } from "../host"
import { PendingPlacementRepository } from "./pending-placement-repository"

export type BoundaryExtractionHandlerConfig = DebouncedOutboxHandlerConfig

/**
 * Dispatches boundary-extraction jobs for messages arriving via the outbox.
 * User messages are LLM-clustered; agent (persona/bot) replies are assigned
 * deterministically to the conversation they reply within (handled in
 * `BoundaryExtractionService.processMessage`) — both flow through this dispatch.
 */
export class BoundaryExtractionHandler extends DebouncedOutboxHandler<OutboxEvent> {
  private readonly jobQueue: MemoryJobSender
  private readonly streams: StreamGate

  constructor(db: Pool, jobQueue: MemoryJobSender, streams: StreamGate, config?: BoundaryExtractionHandlerConfig) {
    super(db, { listenerId: "boundary-extraction", ...config })
    this.jobQueue = jobQueue
    this.streams = streams
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (event.eventType !== "message:created") {
      return
    }

    const payload = parseMessagePayload(event.payload)
    if (!payload) {
      logger.debug({ eventId: event.id.toString() }, "BoundaryExtractionHandler: malformed event, skipping")
      return
    }

    const { streamId, workspaceId, event: messageEvent } = payload

    // E2E streams: boundary extraction inspects message content, which
    // is ciphertext on E2E streams and useless to the LLM.
    if (await this.streams.isSealed(this.db, workspaceId, streamId)) {
      return
    }

    // Every message — user or agent (persona/bot) — belongs to a conversation.
    // User messages are LLM-clustered; agent replies are assigned
    // deterministically in processMessage. Skip only malformed actorless events.
    if (!messageEvent.actorId) {
      return
    }
    // A shared copy mirrors another workspace's channel; its automation runs there.
    if (await this.streams.isMirror(this.db, workspaceId, streamId)) return

    const messageId = messageEvent.payload.messageId
    logger.debug({ streamId, messageId }, "Boundary extraction job dispatched")

    // One listener handles events one at a time in outbox order, so a root stream's line follows the order its
    // messages reached the record. A source that delivers history out of order is placed out of order.
    await withTransaction(this.db, async (client) => {
      const queueMessageId = queueId()
      const enqueued = await PendingPlacementRepository.enqueue(client, {
        workspaceId,
        streamId,
        messageId,
        queueMessageId,
      })
      if (enqueued === "stream_missing") {
        logger.warn({ streamId, messageId }, "Boundary extraction skipped: the message's stream is missing")
        return
      }
      if (enqueued === "already_in_line") return
      await this.jobQueue.send(
        JobQueues.BOUNDARY_EXTRACT,
        { messageId, streamId, workspaceId },
        { messageId: queueMessageId, querier: client }
      )
    })
  }
}
