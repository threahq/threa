import type { JobHandler } from "@threahq/backend-common"
import type { AgentEpisodeSummarizeJobData } from "../../lib/queue"
import { logger } from "../../lib/logger"
import { EpisodeSummaryService } from "./episode-summary-service"

export function createEpisodeSummarizeWorker(deps: {
  episodeSummaryService: EpisodeSummaryService
}): JobHandler<AgentEpisodeSummarizeJobData> {
  return async (job) => {
    const { workspaceId, sessionId } = job.data
    const result = await deps.episodeSummaryService.summarize({ workspaceId, sessionId })
    logger.debug({ jobId: job.id, workspaceId, sessionId, written: result.written }, "episode summary job processed")
  }
}
