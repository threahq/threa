import type { Pool } from "pg"
import { AuthorTypes } from "@threahq/types"
import { logger, type JobHandler } from "@threahq/backend-common"
import { RecordMessageRepository } from "@threahq/record"
import type { StreamGate } from "../host"
import type { MessageEmbeddingJobData } from "../jobs"
import type { EmbeddingServiceLike } from "../memos/embedding-service"
import { embedMessageWithContext } from "./embedding-text"
import { MessageIndexRepository } from "./repository"

export interface MessageEmbeddingWorkerDeps {
  pool: Pool
  embeddingService: EmbeddingServiceLike
  streams: StreamGate
}

/**
 * Three-phase fetch / embed / save so no DB connection is held during the
 * AI call, which can take 200-500ms (INV-41).
 */
export function createMessageEmbeddingWorker(deps: MessageEmbeddingWorkerDeps): JobHandler<MessageEmbeddingJobData> {
  const { pool, embeddingService, streams } = deps

  return async (job) => {
    const { messageId, workspaceId } = job.data

    logger.info({ jobId: job.id, messageId, workspaceId }, "Processing embedding job")

    const message = await RecordMessageRepository.findById(pool, workspaceId, messageId)

    if (!message) {
      logger.warn({ messageId }, "Message not found for embedding generation")
      return
    }

    // Queued before the stream was sealed.
    if (await streams.isSealed(pool, workspaceId, message.streamId)) return

    if (message.deletedAt) {
      logger.debug({ messageId }, "Skipping embedding for deleted message")
      return
    }

    if (message.contentMarkdown.trim().length < 10) {
      logger.debug({ messageId }, "Skipping embedding for very short message")
      await MessageIndexRepository.clearEmbedding(pool, workspaceId, messageId, message.contentMarkdown)
      return
    }

    if (message.authorType === AuthorTypes.SYSTEM) {
      logger.debug({ messageId }, "Skipping embedding for system message")
      return
    }

    await embedMessageWithContext({ pool, embeddingService }, workspaceId, message)

    logger.info({ jobId: job.id, messageId }, "Embedding generated and stored")
  }
}
