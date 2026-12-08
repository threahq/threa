import type { JobHandler } from "@threahq/backend-common"
import type { PdfAssembleJobData } from "../../../lib/queue"
import type { PdfProcessingServiceLike } from "./types"
import { logger } from "../../../lib/logger"

export interface PdfAssembleWorkerDeps {
  pdfProcessingService: PdfProcessingServiceLike
}

/** Phase 3: combine page results into the final document extraction. */
export function createPdfAssembleWorker(deps: PdfAssembleWorkerDeps): JobHandler<PdfAssembleJobData> {
  const { pdfProcessingService } = deps

  return async (job) => {
    const { attachmentId, workspaceId, pdfJobId } = job.data

    logger.info({ jobId: job.id, attachmentId, pdfJobId }, "Starting PDF assemble job")

    await pdfProcessingService.assemble(workspaceId, attachmentId, pdfJobId)

    logger.info({ jobId: job.id, attachmentId }, "PDF assemble job completed")
  }
}
