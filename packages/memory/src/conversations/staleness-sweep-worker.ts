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

/** Idle time before an active conversation fades to stalled: one missed session. */
export const SWEEP_STALLED_AFTER_SECONDS = 24 * 60 * 60
/** Idle time before a stalled (or long-idle active) conversation resolves. */
export const SWEEP_RESOLVED_AFTER_SECONDS = 7 * 24 * 60 * 60
/** Per-run cap so the first sweep over a months-old backlog drains in slices. */
export const SWEEP_BATCH_LIMIT = 200

export interface StalenessSweepWorkerDeps {
  pool: Pool
}

/**
 * Cron-driven fade for conversations the extractor can no longer see: the LLM
 * only closes conversations inside its message window, so out-of-window ones
 * would stay "active" forever (prod audit: hundreds of months-old actives).
 *
 * Transitions + their outbox events commit in one transaction (INV-4/7). The
 * events carry `origin: "staleness-sweep"` so the memo accumulator can ignore
 * pure status fades — re-queueing an idle conversation for memo processing
 * would re-run extraction over months-old content.
 */
export function createStalenessSweepWorker(
  deps: StalenessSweepWorkerDeps
): JobHandler<ConversationStalenessSweepJobData> {
  const { pool } = deps

  return async (job) => {
    // Settling backstop: a quiet stream gets no further extraction pass, so
    // nothing else will ever move its window past these rows. Own transaction —
    // it must land even when no conversation transitioned.
    const settled = await withTransaction(pool, async (client) => {
      const rows = await MessageConversationStateRepository.settleOlderThan(
        client,
        SETTLING_MAX_AGE_SECONDS,
        SWEEP_BATCH_LIMIT
      )
      // The sweep spans workspaces; the emit is workspace-scoped (INV-8).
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

      // Route each event by its conversation's own access root (INV-62). The sweep
      // spans workspaces and reads are workspace-scoped (INV-8), so each
      // workspace's streams and settling are batch reads (INV-56), delivery is
      // resolved once per distinct stream, and the events land in one insertMany.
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
