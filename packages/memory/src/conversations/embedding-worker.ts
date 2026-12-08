import type { Pool } from "pg"
import type { JobHandler } from "@threahq/backend-common"
import type { ConversationEmbeddingJobData } from "../jobs"
import { logger } from "@threahq/backend-common"
import type { StreamGate } from "../host"
import { writeEmbeddingWithSourceHashGuard } from "../memos/embedding-write-guard"
import type { EmbeddingServiceLike } from "../memos/embedding-service"
import { ConversationRepository } from "./repository"
import { isConversationEmbeddable, loadConversationEmbeddingTexts } from "./embedding-text"

export interface ConversationEmbeddingWorkerDeps {
  pool: Pool
  embeddingService: EmbeddingServiceLike
  streams: StreamGate
}

/**
 * Three phases (INV-41): read the conversation and its opener, embed with no
 * connection held, write back under a CAS on the source hash observed before
 * embedding (INV-20).
 */
export function createConversationEmbeddingWorker(
  deps: ConversationEmbeddingWorkerDeps
): JobHandler<ConversationEmbeddingJobData> {
  const { pool, embeddingService, streams } = deps

  return async (job) => {
    const { conversationId, workspaceId } = job.data
    const log = logger.child({ jobId: job.id, conversationId, workspaceId })

    const conversation = await ConversationRepository.findById(pool, workspaceId, conversationId)
    if (!conversation) {
      log.warn("Conversation not found, skipping embedding")
      return
    }
    if (!isConversationEmbeddable(conversation)) {
      log.debug("Conversation has no summary text yet, skipping embedding")
      return
    }
    if (await streams.isSealed(pool, workspaceId, conversation.streamId)) {
      return
    }

    const outcome = await writeEmbeddingWithSourceHashGuard({
      subject: conversationId,
      // Re-read rather than reuse the row above: the guard calls this again
      // after losing the write race, and the winner is exactly what changed.
      loadText: async () => {
        const current = await ConversationRepository.findById(pool, workspaceId, conversationId)
        if (!current || !isConversationEmbeddable(current)) return null
        return (await loadConversationEmbeddingTexts(pool, workspaceId, [current])).get(conversationId) ?? null
      },
      readExpectedHash: async () =>
        (await ConversationRepository.findEmbeddingSourceHashes(pool, workspaceId, [conversationId])).get(
          conversationId
        ) ?? null,
      embed: (text) => embeddingService.embed(text, { workspaceId, functionId: "conversation-embedding" }),
      write: (row) => ConversationRepository.updateEmbeddings(pool, workspaceId, [{ id: conversationId, ...row }]),
    })

    if (outcome === "written") log.info("Conversation embedding stored")
  }
}
