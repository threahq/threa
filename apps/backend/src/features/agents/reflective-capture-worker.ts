import type { JobHandler } from "@threahq/backend-common"
import type { AgentReflectiveCaptureJobData } from "../../lib/queue"
import { logger } from "../../lib/logger"
import { ReflectiveCaptureService } from "./reflective-capture-service"

export function createReflectiveCaptureWorker(deps: {
  reflectiveCaptureService: ReflectiveCaptureService
}): JobHandler<AgentReflectiveCaptureJobData> {
  return async (job) => {
    const { workspaceId, sessionId } = job.data
    const result = await deps.reflectiveCaptureService.capture({ workspaceId, sessionId })
    logger.debug(
      { jobId: job.id, workspaceId, sessionId, captured: result.captured },
      "reflective capture job processed"
    )
  }
}
