import type { Pool } from "pg"
import type { JobHandler } from "@threahq/backend-common"
import type { PersonaAgentJobData } from "../../lib/queue"
import { JobQueues } from "../../lib/queue"
import { AgentTriggers } from "@threahq/types"
import type { ThreaQueueManager } from "../../lib/queue"
import type { PersonaAgentInput, PersonaAgentResult } from "./persona-agent"
import { resolveTurnPurpose } from "./turn-purpose"
import { StreamEventRepository } from "../streams"
import { logger } from "../../lib/logger"

export interface PersonaAgentLike {
  run(input: PersonaAgentInput): Promise<PersonaAgentResult>
}

export interface PersonaAgentWorkerDeps {
  agent: PersonaAgentLike
  serverId: string
  pool: Pool
  jobQueue: ThreaQueueManager
}

export function createPersonaAgentWorker(deps: PersonaAgentWorkerDeps): JobHandler<PersonaAgentJobData> {
  const { agent, serverId, pool, jobQueue } = deps

  return async (job) => {
    const { workspaceId, streamId, messageId, personaId, trigger, followUpId, triggeredBy } = job.data

    logger.info({ jobId: job.id, streamId, messageId, personaId, trigger, followUpId }, "Processing persona agent job")

    if (!triggeredBy || triggeredBy === "system") {
      logger.warn({ jobId: job.id, streamId }, "Persona agent job rejected without an initiating user")
      return
    }

    const result = await agent.run({
      workspaceId,
      streamId,
      messageId,
      personaId,
      serverId,
      purpose: resolveTurnPurpose(job.data),
      initiatingUserId: triggeredBy,
      attempt: job.attempt,
      maxAttempts: job.maxAttempts,
    })

    if (result.status === "failed") {
      if (result.retryable === false) {
        logger.warn(
          { jobId: job.id, streamId, sessionId: result.sessionId },
          "Persona agent failed with a non-retryable provider error, not retrying"
        )
        return
      }
      throw new Error(`Persona agent failed for session ${result.sessionId}`)
    }

    logger.info({ jobId: job.id, ...result }, "Persona agent job completed")

    if (result.status === "completed" && result.sessionId && result.messagesSent > 0) {
      await jobQueue.send(JobQueues.AGENT_EPISODE_SUMMARIZE, { workspaceId, sessionId: result.sessionId })
    }

    if (result.status === "completed" && result.sessionId) {
      await jobQueue.send(JobQueues.AGENT_REFLECTIVE_CAPTURE, { workspaceId, sessionId: result.sessionId })
    }

    if (result.status === "completed" && result.lastSeenSequence !== undefined && trigger !== AgentTriggers.MENTION) {
      await checkForUnseenMessages({
        pool,
        jobQueue,
        workspaceId,
        streamId: result.streamId ?? streamId,
        personaId: result.personaId ?? personaId,
        lastSeenSequence: result.lastSeenSequence,
        trigger,
        previousJobId: job.id,
      })
    }
  }
}

export async function checkForUnseenMessages(params: {
  pool: Pool
  jobQueue: ThreaQueueManager
  workspaceId: string
  streamId: string
  personaId: string
  lastSeenSequence: bigint
  trigger?: typeof AgentTriggers.MENTION
  previousJobId: string
}): Promise<void> {
  const { pool, jobQueue, workspaceId, streamId, personaId, lastSeenSequence, trigger, previousJobId } = params

  const latestUserMessage = await StreamEventRepository.getLatestUnseenUserMessage(
    pool,
    workspaceId,
    streamId,
    lastSeenSequence
  )

  if (!latestUserMessage) {
    return
  }

  logger.info(
    {
      streamId,
      lastSeenSequence: lastSeenSequence.toString(),
      latestUserMessageSequence: latestUserMessage.sequence.toString(),
      previousJobId,
    },
    "Found unseen user messages after session completion, dispatching follow-up job"
  )

  await jobQueue.send(JobQueues.PERSONA_AGENT, {
    workspaceId,
    streamId,
    messageId: `followup_${previousJobId}`,
    personaId,
    triggeredBy: latestUserMessage.authorId,
    trigger,
  })
}
