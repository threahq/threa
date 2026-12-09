import type { Pool } from "pg"
import type { JobHandler } from "@threahq/backend-common"
import type { AttachmentEmbeddingJobData } from "../../lib/queue"
import type { EmbeddingServiceLike } from "@threahq/memory"
import { logger } from "../../lib/logger"
import { AttachmentExtractionRepository } from "./extraction-repository"
import { isContentTypeEmbeddable, MIN_SUMMARY_LENGTH } from "./embedding-config"

export interface AttachmentEmbeddingWorkerDeps {
  pool: Pool
  embeddingService: EmbeddingServiceLike
}

export function createAttachmentEmbeddingWorker(
  deps: AttachmentEmbeddingWorkerDeps
): JobHandler<AttachmentEmbeddingJobData> {
  const { pool, embeddingService } = deps

  return async (job) => {
    const { attachmentId, workspaceId } = job.data
    const log = logger.child({ jobId: job.id, attachmentId, workspaceId })

    const extraction = await AttachmentExtractionRepository.findByAttachmentId(pool, workspaceId, attachmentId)
    if (!extraction) {
      log.warn("Extraction not found, skipping embedding")
      return
    }

    if (!isContentTypeEmbeddable(extraction.contentType)) {
      log.debug({ contentType: extraction.contentType }, "Skipping embedding for ineligible content type")
      return
    }

    const summary = extraction.summary.trim()
    if (summary.length < MIN_SUMMARY_LENGTH) {
      log.debug({ summaryLength: summary.length }, "Skipping embedding for very short summary")
      return
    }

    const embedding = await embeddingService.embed(summary, {
      workspaceId,
      functionId: "attachment-summary-embedding",
    })

    const updated = await AttachmentExtractionRepository.updateSummaryEmbedding(
      pool,
      workspaceId,
      attachmentId,
      embedding
    )
    if (!updated) {
      log.info("Extraction was deleted between fetch and write, embedding discarded")
      return
    }

    log.info({ contentType: extraction.contentType }, "Attachment summary embedding stored")
  }
}
