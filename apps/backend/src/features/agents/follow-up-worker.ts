import type { JobHandler } from "@threahq/backend-common"
import type { AgentFollowUpFireJobData } from "../../lib/queue"
import { logger } from "../../lib/logger"
import { AgentFollowUpService } from "./follow-up-service"

export function createAgentFollowUpFireWorker(deps: {
  agentFollowUpService: AgentFollowUpService
}): JobHandler<AgentFollowUpFireJobData> {
  return async (job) => {
    const { workspaceId, followUpId } = job.data
    const result = await deps.agentFollowUpService.fire({ workspaceId, followUpId })
    logger.debug({ jobId: job.id, workspaceId, followUpId, fired: result.fired }, "agent follow-up fire processed")
  }
}
