import type { Pool } from "pg"
import type { JobHandler } from "@threahq/backend-common"
import type { BoundaryExtractionJobData } from "../jobs"
import type { BoundaryExtractionService } from "./boundary-extraction-service"
import { logger, QueueRepository, withTransaction } from "@threahq/backend-common"
import { PendingPlacementRepository } from "./pending-placement-repository"
import { PLACEMENT_WAIT_FALLBACK_MS } from "./boundary-extraction/config"

export interface BoundaryExtractionWorkerDeps {
  pool: Pool
  service: BoundaryExtractionService
}

/** Thrown while an earlier message of the same root stream still waits to be placed; the host defers the job. */
export class PlacementNotYetError extends Error {
  constructor(readonly rootStreamId: string) {
    super(`Placement waits its turn in root stream ${rootStreamId}`)
    this.name = "PlacementNotYetError"
  }
}

/** The queue `deferFor` delay for a message still waiting its turn; null for every other failure. */
export function deferWaitingPlacement(error: Error): number | null {
  return error instanceof PlacementNotYetError ? PLACEMENT_WAIT_FALLBACK_MS : null
}

export function createBoundaryExtractionWorker(
  deps: BoundaryExtractionWorkerDeps
): JobHandler<BoundaryExtractionJobData> {
  const { pool, service } = deps

  return async (job) => {
    const { messageId, streamId, workspaceId } = job.data

    const turn = await PendingPlacementRepository.findTurn(pool, { workspaceId, messageId, queueMessageId: job.id })
    if (turn?.waits) {
      throw new PlacementNotYetError(turn.rootStreamId)
    }

    logger.info({ jobId: job.id, messageId, streamId }, "Processing boundary extraction job")

    const conversation = await service.processMessage(messageId, streamId, workspaceId)
    if (turn) {
      // One transaction: a wake that fails takes the departure back with it, so the retry still has a row to leave by.
      await withTransaction(pool, async (client) => {
        const next = await PendingPlacementRepository.leave(client, workspaceId, turn)
        if (next) await QueueRepository.wake(client, next)
      })
    }

    if (conversation) {
      logger.info({ jobId: job.id, conversationId: conversation.id, messageId }, "Boundary extraction job completed")
    } else {
      logger.warn({ jobId: job.id, messageId }, "Boundary extraction produced no conversation")
    }
  }
}
