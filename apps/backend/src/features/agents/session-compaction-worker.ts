import type { JobHandler } from "@threahq/backend-common"
import type { AgentSessionCompactJobData } from "../../lib/queue"
import type { SessionCompactionService } from "./session-compaction-service"

export function createSessionCompactWorker(deps: {
  sessionCompactionService: SessionCompactionService
}): JobHandler<AgentSessionCompactJobData> {
  return async (job) => {
    await deps.sessionCompactionService.compact(job.data)
  }
}
