import type { Pool } from "pg"
import { logger } from "@threahq/backend-common"
import { MemoryJobQueues as JobQueues, type MemoryJobSender } from "../jobs"
import { DebouncedOutboxHandler, type DebouncedOutboxHandlerConfig, type OutboxEvent } from "@threahq/backend-common"
import {
  isMemoryOutboxEventType,
  type ConversationCreatedOutboxPayload,
  type ConversationUpdatedOutboxPayload,
} from "../outbox"
import type { StreamGate } from "../host"
import { isConversationEmbeddable } from "./embedding-text"

/**
 * Enqueues `CONVERSATION_EMBEDDING_GENERATE` when a conversation is created or
 * updated with a topic summary or summary. Pure status fades from the
 * staleness sweep carry no new text and are skipped; the worker's source hash
 * dedupes everything else.
 */
export class ConversationEmbeddingHandler extends DebouncedOutboxHandler<OutboxEvent> {
  private readonly jobQueue: MemoryJobSender
  private readonly streams: StreamGate

  constructor(db: Pool, jobQueue: MemoryJobSender, streams: StreamGate, config?: DebouncedOutboxHandlerConfig) {
    super(db, { listenerId: "conversation-embedding", ...config })
    this.jobQueue = jobQueue
    this.streams = streams
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (
      !isMemoryOutboxEventType(event, "conversation:created") &&
      !isMemoryOutboxEventType(event, "conversation:updated")
    ) {
      return
    }

    const payload: ConversationCreatedOutboxPayload | ConversationUpdatedOutboxPayload = event.payload
    if ("origin" in payload && payload.origin === "staleness-sweep") {
      return
    }
    if (!isConversationEmbeddable(payload.conversation)) {
      return
    }
    if (await this.streams.isSealed(this.db, payload.workspaceId, payload.streamId)) {
      logger.debug({ conversationId: payload.conversationId }, "Skipping embedding for sealed stream conversation")
      return
    }

    await this.jobQueue.send(JobQueues.CONVERSATION_EMBEDDING_GENERATE, {
      conversationId: payload.conversationId,
      workspaceId: payload.workspaceId,
    })
  }
}
