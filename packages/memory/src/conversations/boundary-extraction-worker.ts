import type { Pool } from "pg"
import type { JobHandler } from "@threahq/backend-common"
import type { BoundaryExtractionJobData } from "../jobs"
import type { BoundaryExtractionService } from "./boundary-extraction-service"
import { logger } from "@threahq/backend-common"
import { PendingPlacementRepository } from "./pending-placement-repository"
import { PLACEMENT_WAIT_CAP_MS, PLACEMENT_WAIT_STEP_MS } from "./boundary-extraction/config"

export interface BoundaryExtractionWorkerDeps {
  pool: Pool
  service: BoundaryExtractionService
}

/** Thrown while earlier messages of the same root stream still wait to be placed; the host defers the job. */
export class PlacementNotYetError extends Error {
  constructor(
    readonly ahead: number,
    readonly rootStreamId: string
  ) {
    super(`Placement waits: ${ahead} ahead in root stream ${rootStreamId}`)
    this.name = "PlacementNotYetError"
  }
}

/** The queue `deferFor` delay for a message still waiting its turn; null for every other failure. */
export function deferWaitingPlacement(error: Error): number | null {
  if (!(error instanceof PlacementNotYetError)) return null
  return Math.min(error.ahead * PLACEMENT_WAIT_STEP_MS, PLACEMENT_WAIT_CAP_MS)
}

export function createBoundaryExtractionWorker(
  deps: BoundaryExtractionWorkerDeps
): JobHandler<BoundaryExtractionJobData> {
  const { pool, service } = deps

  return async (job) => {
    const { messageId, streamId, workspaceId } = job.data

    const turn = await PendingPlacementRepository.findTurn(pool, { workspaceId, messageId, queueMessageId: job.id })
    if (turn && turn.ahead > 0) {
      throw new PlacementNotYetError(turn.ahead, turn.rootStreamId)
    }

    logger.info({ jobId: job.id, messageId, streamId }, "Processing boundary extraction job")

    const conversation = await service.processMessage(messageId, streamId, workspaceId)
    if (turn) {
      await PendingPlacementRepository.leave(pool, workspaceId, turn)
    }

    if (conversation) {
      logger.info({ jobId: job.id, conversationId: conversation.id, messageId }, "Boundary extraction job completed")
    } else {
      logger.warn({ jobId: job.id, messageId }, "Boundary extraction produced no conversation")
    }
  }
}
