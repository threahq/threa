import type { JobHandler } from "@threahq/backend-common"
import type { PdfPrepareJobData } from "../../../lib/queue"
import type { PdfProcessingServiceLike } from "./types"
import { logger } from "../../../lib/logger"

export interface PdfPrepareWorkerDeps {
  pdfProcessingService: PdfProcessingServiceLike
}

export function createPdfPrepareWorker(deps: PdfPrepareWorkerDeps): JobHandler<PdfPrepareJobData> {
  const { pdfProcessingService } = deps

  return async (job) => {
    const { attachmentId, workspaceId, filename } = job.data

    logger.info({ jobId: job.id, attachmentId, filename }, "Starting PDF prepare job")

    await pdfProcessingService.prepare(workspaceId, attachmentId)

    logger.info({ jobId: job.id, attachmentId }, "PDF prepare job completed")
  }
}
