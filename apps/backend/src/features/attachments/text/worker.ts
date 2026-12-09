import type { JobHandler } from "@threahq/backend-common"
import type { TextProcessJobData } from "../../../lib/queue"
import type { TextProcessingServiceLike } from "./types"
import { logger } from "../../../lib/logger"

export interface TextProcessingWorkerDeps {
  textProcessingService: TextProcessingServiceLike
}

export function createTextProcessingWorker(deps: TextProcessingWorkerDeps): JobHandler<TextProcessJobData> {
  const { textProcessingService } = deps

  return async (job) => {
    const { attachmentId, workspaceId, filename } = job.data

    logger.info({ jobId: job.id, attachmentId, filename }, "Processing text file job")

    await textProcessingService.processText(workspaceId, attachmentId)

    logger.info({ jobId: job.id, attachmentId }, "Text processing job completed")
  }
}
