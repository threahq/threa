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

    if (await this.streams.isSealed(this.db, workspaceId, streamId)) {
      return
    }

    if (!messageEvent.actorId) {
      return
    }
    if (await this.streams.isMirror(this.db, workspaceId, streamId)) return

    const messageId = messageEvent.payload.messageId
    logger.debug({ streamId, messageId }, "Boundary extraction job dispatched")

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
