import type { Pool } from "pg"
import {
  DebouncedOutboxHandler,
  logger,
  type DebouncedOutboxHandlerConfig,
  type OutboxEvent,
} from "@threahq/backend-common"
import { parseMessagePayload } from "@threahq/record"
import { MemoryJobQueues as JobQueues, type MemoryJobSender } from "../jobs"
import { isMemoryOutboxEventType } from "../outbox"
import type { StreamGate } from "../host"

/**
 * Embedding generation runs async - messages are immediately searchable via
 * keyword search, and become semantically searchable once the embedding is ready.
 * An edit re-embeds the message with its new text, and conversation
 * assignment/reassignment events re-embed it with its (now-known)
 * conversation context.
 */
export class MessageEmbeddingHandler extends DebouncedOutboxHandler<OutboxEvent> {
  private readonly jobQueue: MemoryJobSender
  private readonly streams: StreamGate

  constructor(db: Pool, jobQueue: MemoryJobSender, streams: StreamGate, config?: DebouncedOutboxHandlerConfig) {
    super(db, { listenerId: "embedding", ...config })
    this.jobQueue = jobQueue
    this.streams = streams
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (event.eventType === "message:created" || event.eventType === "message:edited") {
      const payload = parseMessagePayload(event.payload)
      if (!payload) {
        logger.debug({ eventId: event.id.toString() }, "MessageEmbeddingHandler: malformed event, skipping")
        return
      }

      if (payload.event.actorType === "system") {
        return
      }

      await this.dispatch(
        payload.workspaceId,
        payload.streamId,
        payload.event.payload.messageId,
        "Embedding job dispatched"
      )
      return
    }

    if (isMemoryOutboxEventType(event, "conversation:message_assigned")) {
      const payload = event.payload
      if (!payload.isPrimary) return

      await this.dispatch(
        payload.workspaceId,
        payload.streamId,
        payload.messageId,
        "Embedding job dispatched for assigned message"
      )
      return
    }

    if (isMemoryOutboxEventType(event, "conversation:message_reassigned")) {
      const payload = event.payload
      await this.dispatch(
        payload.workspaceId,
        payload.streamId,
        payload.messageId,
        "Embedding job dispatched for reassigned message"
      )
    }
  }

  private async dispatch(workspaceId: string, streamId: string, messageId: string, logMessage: string): Promise<void> {
    // Sealed streams: contentMarkdown is ciphertext, so an embedding of it
    // is meaningless. Skip without inspecting the message.
    if (await this.streams.isSealed(this.db, workspaceId, streamId)) {
      return
    }
    // A mirror copies another workspace's channel; its automation runs there.
    if (await this.streams.isMirror(this.db, workspaceId, streamId)) return

    logger.debug({ messageId }, logMessage)

    await this.jobQueue.send(JobQueues.MESSAGE_EMBEDDING_GENERATE, { messageId, workspaceId })
  }
}
