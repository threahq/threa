import { AgentSessionStatuses } from "@threahq/types"
import type { Pool } from "pg"
import type { AgentSessionFailureKind, AISpendDenialReason } from "@threahq/types"
import type { Server } from "socket.io"
import type { Querier } from "../../db"
import { AgentSessionRepository } from "./session-repository"
import { emitAgentActivityEnded } from "./activity-indicator"
import { collectSessionEffects } from "./session-effects"
import { StreamRepository, StreamEventRepository } from "../streams"
import { OutboxRepository } from "../../lib/outbox"
import { withTransaction } from "../../db"
import { eventId } from "../../lib/id"
import { logger } from "../../lib/logger"

export interface OrphanSessionCleanup {
  start(): void
  stop(): void
}

const ORPHAN_ERROR = "Session orphaned (stale heartbeat)"

export async function failSessionWithLifecycleInTransaction(
  tx: Querier,
  session: { id: string; workspaceId: string; streamId: string; personaId: string },
  stream: Awaited<ReturnType<typeof StreamRepository.findById>>,
  error: string,
  onFailed?: (tx: Querier) => Promise<void>,
  options: { spendDenial?: AISpendDenialReason; failureKind?: AgentSessionFailureKind } = {}
): Promise<boolean> {
  const { id: sessionId, workspaceId, streamId, personaId } = session
  const failed = await AgentSessionRepository.updateStatus(tx, workspaceId, sessionId, AgentSessionStatuses.FAILED, {
    error,
    onlyIfStatus: AgentSessionStatuses.RUNNING,
  })
  if (!failed) return false
  if (onFailed) await onFailed(tx)
  if (stream) {
    const steps = await AgentSessionRepository.findStepsBySession(tx, workspaceId, sessionId)
    const streamEvent = await StreamEventRepository.insert(tx, {
      id: eventId(),
      workspaceId: stream.workspaceId,
      streamId,
      eventType: "agent_session:failed",
      payload: {
        sessionId,
        stepCount: steps.length,
        effects: collectSessionEffects(steps),
        error,
        traceId: sessionId,
        failedAt: new Date().toISOString(),
        ...(options.spendDenial && { spendDenial: options.spendDenial }),
        ...(options.failureKind && { failureKind: options.failureKind }),
      },
      actorId: personaId,
      actorType: "persona",
    })
    await OutboxRepository.insert(tx, "agent_session:failed", {
      workspaceId: stream.workspaceId,
      streamId,
      rootStreamId: stream.rootStreamId ?? stream.id,
      event: streamEvent,
    })
  }
  return true
}

export async function failSessionWithLifecycle(
  pool: Pool,
  io: Server,
  session: { id: string; workspaceId: string; streamId: string; personaId: string; triggerMessageId: string | null },
  error: string,
  onFailed?: (tx: Querier) => Promise<void>
): Promise<boolean> {
  const { id: sessionId, workspaceId, streamId } = session
  const stream = await StreamRepository.findById(pool, workspaceId, streamId)

  const won = await withTransaction(pool, (tx) =>
    failSessionWithLifecycleInTransaction(tx, session, stream, error, onFailed)
  )

  if (won && stream) {
    emitAgentActivityEnded(io, {
      workspaceId: stream.workspaceId,
      streamId: stream.id,
      parentStreamId: stream.rootStreamId,
      sessionId,
      triggerMessageId: session.triggerMessageId,
    })
  }
  return won
}

export const ORPHAN_SESSION_STALE_THRESHOLD_SECONDS = 60

export function createOrphanSessionCleanup(
  pool: Pool,
  io: Server,
  options: {
    intervalMs?: number
    staleThresholdSeconds?: number
    onSessionFailed?: (tx: Querier, session: { id: string; streamId: string; workspaceId: string }) => Promise<void>
  } = {}
): OrphanSessionCleanup {
  const {
    intervalMs = 15_000,
    staleThresholdSeconds = ORPHAN_SESSION_STALE_THRESHOLD_SECONDS,
    onSessionFailed,
  } = options

  let timer: ReturnType<typeof setInterval> | null = null

  const cleanup = async () => {
    try {
      const orphaned = await AgentSessionRepository.findOrphaned(pool, staleThresholdSeconds)

      if (orphaned.length === 0) return

      logger.info({ count: orphaned.length }, "Found orphaned sessions, marking as failed")

      for (const session of orphaned) {
        try {
          const won = await failSessionWithLifecycle(pool, io, session, ORPHAN_ERROR, async (tx) => {
            if (!onSessionFailed) return
            const stream = await StreamRepository.findById(tx, session.workspaceId, session.streamId)
            if (stream) await onSessionFailed(tx, session)
          })
          if (won) {
            logger.info({ sessionId: session.id, streamId: session.streamId }, "Marked orphaned session as failed")
          }
        } catch (err) {
          logger.error({ err, sessionId: session.id }, "Failed to mark orphaned session as failed")
        }
      }
    } catch (err) {
      logger.error({ err }, "Error during orphan session cleanup")
    }
  }

  return {
    start() {
      if (timer) return
      logger.info({ intervalMs, staleThresholdSeconds }, "Starting orphan session cleanup")
      timer = setInterval(cleanup, intervalMs)
      cleanup()
    },

    stop() {
      if (timer) {
        clearInterval(timer)
        timer = null
        logger.info("Stopped orphan session cleanup")
      }
    },
  }
}
