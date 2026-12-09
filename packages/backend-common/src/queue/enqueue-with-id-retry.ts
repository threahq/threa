import type { PoolClient } from "pg"
import { isUniqueViolation } from "../errors"
import { logger } from "../logger"
import { QueueRepository } from "./repository"
import type { QueueJobMap } from "./job"

export interface EnqueueQueuedJobParams<M extends QueueJobMap<M>, Q extends keyof M & string> {
  queueName: Q
  workspaceId: string
  payload: M[Q]
  processAfter: Date
  generateId: () => string
  maxRetries?: number
}

const DEFAULT_MAX_RETRIES = 5

export async function enqueueQueuedJob<M extends QueueJobMap<M>, Q extends keyof M & string>(
  client: PoolClient,
  params: EnqueueQueuedJobParams<M, Q>
): Promise<string> {
  const max = params.maxRetries ?? DEFAULT_MAX_RETRIES
  const now = new Date()
  let queueId = params.generateId()

  for (let attempt = 1; attempt <= max; attempt++) {
    try {
      await QueueRepository.insert(client, {
        id: queueId,
        queueName: params.queueName,
        workspaceId: params.workspaceId,
        payload: params.payload,
        processAfter: params.processAfter,
        insertedAt: now,
      })
      return queueId
    } catch (err) {
      if (!isUniqueViolation(err, "queue_messages_pkey")) throw err
      if (attempt >= max) {
        logger.error({ attempt, queueId, queueName: params.queueName }, "Gave up after repeated queue id collisions")
        throw err
      }
      logger.warn({ attempt, queueId, queueName: params.queueName }, "Queue id collision; retrying")
      queueId = params.generateId()
    }
  }

  throw new Error(`Failed to insert ${params.queueName} queue row after ${max} retries`)
}
