import type { JobHandler } from "@threahq/backend-common"
import type { ScheduledMessageSendJobData } from "../../lib/queue"
import { logger } from "../../lib/logger"
import { ScheduledMessagesService } from "./service"

export function createScheduledMessageSendWorker(deps: {
  scheduledMessagesService: ScheduledMessagesService
}): JobHandler<ScheduledMessageSendJobData> {
  return async (job) => {
    const { workspaceId, scheduledMessageId, userId } = job.data
    const result = await deps.scheduledMessagesService.fire({
      workspaceId,
      scheduledMessageId,
    })

    if (result.fired) {
      logger.info({ jobId: job.id, scheduledMessageId, workspaceId, userId }, "scheduled_message fired")
      return
    }

    if (result.reschedule) {
      throw new Error("scheduled_message lock contended; will retry")
    }

    logger.debug(
      { jobId: job.id, scheduledMessageId, workspaceId, userId },
      "scheduled_message fire skipped (already sent, cancelled, or marked failed)"
    )
  }
}

export { ScheduledMessagesService }
