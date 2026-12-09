import type { JobHandler } from "@threahq/backend-common"
import type { PdfProcessPageJobData } from "../../../lib/queue"
import type { PdfProcessingServiceLike } from "./types"
import { logger } from "../../../lib/logger"

export interface PdfPageWorkerDeps {
  pdfProcessingService: PdfProcessingServiceLike
}

export function createPdfPageWorker(deps: PdfPageWorkerDeps): JobHandler<PdfProcessPageJobData> {
  const { pdfProcessingService } = deps

  return async (job) => {
    const { attachmentId, workspaceId, pageNumber, pdfJobId } = job.data

    logger.info({ jobId: job.id, attachmentId, pageNumber, pdfJobId }, "Processing PDF page job")

    await pdfProcessingService.processPage(workspaceId, attachmentId, pageNumber, pdfJobId)

    logger.info({ jobId: job.id, attachmentId, pageNumber }, "PDF page job completed")
  }
}
