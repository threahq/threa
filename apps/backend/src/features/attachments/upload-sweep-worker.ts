import type { JobHandler } from "@threahq/backend-common"
import type { AttachmentUploadSweepJobData } from "../../lib/queue"
import type { AttachmentService } from "./service"

export interface AttachmentUploadSweepWorkerDeps {
  attachmentService: AttachmentService
}

export function createAttachmentUploadSweepWorker(
  deps: AttachmentUploadSweepWorkerDeps
): JobHandler<AttachmentUploadSweepJobData> {
  return async () => {
    await deps.attachmentService.sweepStaleUploads()
  }
}
