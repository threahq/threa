import type { Pool } from "pg"
import type { JobHandler } from "@threahq/backend-common"
import type { ConversationStalenessSweepJobData } from "../jobs"
import { withTransaction } from "@threahq/backend-common"
import { RecordStreamRepository as StreamRepository } from "@threahq/record"
import { MemoryOutboxRepository as OutboxRepository } from "../outbox"
import { ConversationRepository } from "./repository"
import { MessageConversationStateRepository } from "./settling-repository"
import { emitSettledConversationUpdates } from "./settling-service"
import { SETTLING_MAX_AGE_SECONDS } from "./boundary-extraction/config"
import { addStalenessFields } from "./staleness"
import { resolveConversationDelivery } from "./conversation-delivery"
import { logger } from "@threahq/backend-common"

export const SWEEP_STALLED_AFTER_SECONDS = 24 * 60 * 60
export const SWEEP_RESOLVED_AFTER_SECONDS = 7 * 24 * 60 * 60
export const SWEEP_BATCH_LIMIT = 200

export interface StalenessSweepWorkerDeps {
  pool: Pool
}

export function createStalenessSweepWorker(
  deps: StalenessSweepWorkerDeps
): JobHandler<ConversationStalenessSweepJobData> {
  const { pool } = deps

  return async (job) => {
    const settled = await withTransaction(pool, async (client) => {
      const rows = await MessageConversationStateRepository.settleOlderThan(
        client,
        SETTLING_MAX_AGE_SECONDS,
        SWEEP_BATCH_LIMIT
      )
      const byWorkspace = new Map<string, typeof rows>()
      for (const row of rows) {
        const existing = byWorkspace.get(row.workspaceId)
        if (existing) existing.push(row)
        else byWorkspace.set(row.workspaceId, [row])
      }
      for (const [wsId, wsRows] of byWorkspace) {
        await emitSettledConversationUpdates(client, wsId, wsRows)
      }
      return rows
    })
    if (settled.length > 0) {
      logger.info({ jobId: job.id, settled: settled.length }, "Staleness sweep settled stale settling assignments")
    }

    const swept = await withTransaction(pool, async (client) => {
      const transitioned = await ConversationRepository.sweepStale(client, {
        stalledAfterSeconds: SWEEP_STALLED_AFTER_SECONDS,
        resolvedAfterSeconds: SWEEP_RESOLVED_AFTER_SECONDS,
        limit: SWEEP_BATCH_LIMIT,
      })
      if (transitioned.length === 0) return 0

      const conversationsByWorkspace = new Map<string, typeof transitioned>()
      for (const conv of transitioned) {
        const group = conversationsByWorkspace.get(conv.workspaceId)
        if (group) group.push(conv)
        else conversationsByWorkspace.set(conv.workspaceId, [conv])
      }
      const events = []
      for (const [workspaceId, conversations] of conversationsByWorkspace) {
        const streamIds = [...new Set(conversations.map((c) => c.streamId))]
        const streams = await StreamRepository.findByIds(client, workspaceId, streamIds)
        const streamById = new Map(streams.map((s) => [s.id, s]))
        const deliveryByStreamId = new Map<string, Awaited<ReturnType<typeof resolveConversationDelivery>>>()
        for (const id of streamIds) {
          deliveryByStreamId.set(id, await resolveConversationDelivery(client, streamById.get(id) ?? null))
        }
        const settlingByConversation = await MessageConversationStateRepository.listSettlingByConversationIds(
          client,
          workspaceId,
          conversations.map((c) => c.id)
        )
        for (const conv of conversations) {
          const delivery = deliveryByStreamId.get(conv.streamId)
          events.push({
            eventType: "conversation:updated" as const,
            payload: {
              workspaceId,
              streamId: conv.streamId,
              conversationId: conv.id,
              conversation: addStalenessFields(conv),
              parentStreamId: delivery?.parentStreamId,
              streamVisibility: delivery?.streamVisibility,
              settlingMessageIds: settlingByConversation.get(conv.id) ?? [],
              origin: "staleness-sweep" as const,
            },
          })
        }
      }
      await OutboxRepository.insertMany(client, events)
      return transitioned.length
    })

    if (swept > 0) {
      logger.info({ jobId: job.id, swept }, "Staleness sweep transitioned idle conversations")
    }
  }
}
