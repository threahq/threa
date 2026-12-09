import type { Pool } from "pg"
import { DebouncedOutboxHandler, type DebouncedOutboxHandlerConfig } from "@threahq/backend-common"
import { isOneOfOutboxEventType } from "../../lib/outbox"
import type { OutboxEvent } from "../../lib/outbox"
import type { JobHandler } from "@threahq/backend-common"
import type { ThreaQueueManager, ContextBagPrecomputeJobData } from "../../lib/queue"
import { JobQueues } from "../../lib/queue"
import type { AI } from "@threahq/agent-runtime"
import { CompanionModes, StreamTypes } from "@threahq/types"
import { logger } from "../../lib/logger"
import { StreamRepository } from "../streams"
import { ContextBagRepository, persistSnapshot, resolveBagForStream } from "./context-bag"

export type ContextBagPrecomputeHandlerConfig = DebouncedOutboxHandlerConfig

const HANDLER_CONFIG: DebouncedOutboxHandlerConfig = {
  batchSize: 50,
  maxWaitMs: 250,
}

export const CONTEXT_BAG_PRECOMPUTE_QUEUE = JobQueues.CONTEXT_BAG_PRECOMPUTE

export class ContextBagPrecomputeHandler extends DebouncedOutboxHandler<OutboxEvent> {
  private readonly jobQueue: ThreaQueueManager

  constructor(db: Pool, jobQueue: ThreaQueueManager, config?: ContextBagPrecomputeHandlerConfig) {
    super(db, { listenerId: "context-bag-precompute", ...HANDLER_CONFIG, ...config })
    this.jobQueue = jobQueue
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (!isOneOfOutboxEventType(event, ["stream:created"])) {
      return
    }

    const { workspaceId, streamId, stream } = event.payload
    if (stream.type !== StreamTypes.SCRATCHPAD && stream.type !== StreamTypes.ASIDE) {
      return
    }
    if (stream.companionMode !== CompanionModes.ON) {
      return
    }

    const bag = await ContextBagRepository.findByStream(this.db, workspaceId, streamId)
    if (!bag) {
      return
    }

    await this.jobQueue.send(CONTEXT_BAG_PRECOMPUTE_QUEUE, {
      workspaceId,
      streamId,
      bagId: bag.id,
    })
    logger.info({ streamId, bagId: bag.id }, "context-bag precompute job dispatched")
  }
}

export interface ContextBagPrecomputeWorkerDeps {
  pool: Pool
  ai: AI
}

export function createContextBagPrecomputeWorker(
  deps: ContextBagPrecomputeWorkerDeps
): JobHandler<ContextBagPrecomputeJobData> {
  const { pool, ai } = deps

  return async (job) => {
    const { workspaceId, streamId, bagId } = job.data
    logger.info({ jobId: job.id, streamId, bagId }, "Processing context-bag precompute job")

    const stream = await StreamRepository.findById(pool, workspaceId, streamId)
    if (!stream) {
      logger.warn({ streamId }, "context-bag precompute: stream missing, skipping")
      return
    }

    const resolved = await resolveBagForStream({ pool, ai, costContext: { workspaceId, origin: "system" } }, streamId, {
      skipIfAlreadyRendered: true,
    })
    if (!resolved) {
      logger.info({ streamId, bagId }, "context-bag precompute: already rendered, skipping")
      return
    }

    await persistSnapshot(pool, workspaceId, resolved.bagId, resolved.nextSnapshot)
    logger.info({ streamId, bagId: resolved.bagId }, "context-bag precompute: summary warmed + snapshot persisted")
  }
}
