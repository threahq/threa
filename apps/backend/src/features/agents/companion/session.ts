import { AgentSessionStatuses } from "@threahq/types"
import { APICallError, RetryError } from "ai"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import type { Pool } from "pg"
import type { AgentSessionRerunContext } from "@threahq/types"
import { withTransaction, type Querier } from "../../../db"
import { AgentSessionRepository, type AgentSession, type SessionTranscript } from "../session-repository"
import { collectSessionEffects } from "../session-effects"
import { OutboxRepository } from "../../../lib/outbox"
import { StreamEventRepository } from "../../streams"
import { eventId, sessionId } from "../../../lib/id"
import { logger } from "../../../lib/logger"

function isProviderCallError(err: unknown): boolean {
  return APICallError.isInstance(err) || (RetryError.isInstance(err) && APICallError.isInstance(err.lastError))
}

export type WithSessionResult =
  | { status: "skipped"; sessionId: string | null; reason: string }
  | { status: "completed"; sessionId: string; messagesSent: number; sentMessageIds: string[]; lastSeenSequence: bigint }
  | { status: "failed"; sessionId: string; willRetry: boolean; retryable: boolean }

export async function withCompanionSession(
  params: {
    pool: Pool
    triggerMessageId: string
    streamId: string
    rootStreamId?: string
    personaId: string
    personaName: string
    workspaceId: string
    serverId: string
    initialSequence: bigint
    triggerMessageRevision?: number | null
    supersedesSessionId?: string | null
    rerunContext?: AgentSessionRerunContext
    attempt?: number
    maxAttempts?: number
    onTerminalFailure?: (db: Querier, error: string) => Promise<void>
    onCompletedWithMessages?: (db: Querier, at: Date) => Promise<void>
  },
  work: (
    session: AgentSession,
    pool: Pool,
    reportTurnRoute: (route: string) => void
  ) => Promise<{
    messagesSent: number
    sentMessageIds: string[]
    lastSeenSequence: bigint
    transcript?: SessionTranscript | null
  }>
): Promise<WithSessionResult> {
  const {
    pool,
    triggerMessageId,
    streamId,
    rootStreamId = streamId,
    personaId,
    personaName,
    workspaceId,
    serverId,
    initialSequence,
    triggerMessageRevision,
    supersedesSessionId,
    rerunContext,
    attempt,
    maxAttempts,
    onTerminalFailure,
    onCompletedWithMessages,
  } = params

  const setupResult = await withTransaction(pool, async (db) => {
    const existingSession = await AgentSessionRepository.findByTriggerMessage(
      db,
      workspaceId,
      triggerMessageId,
      undefined,
      personaId
    )

    if (existingSession) {
      if (existingSession.status === AgentSessionStatuses.COMPLETED) {
        logger.info({ sessionId: existingSession.id }, "Session already completed")
        return { status: "skipped" as const, sessionId: null, reason: "session already completed" }
      }

      if (
        existingSession.status === AgentSessionStatuses.RUNNING ||
        existingSession.status === AgentSessionStatuses.PENDING ||
        existingSession.status === AgentSessionStatuses.FAILED
      ) {
        const session = await AgentSessionRepository.updateStatus(
          db,
          workspaceId,
          existingSession.id,
          AgentSessionStatuses.RUNNING,
          {
            serverId,
            onlyIfStatusIn: [AgentSessionStatuses.RUNNING, AgentSessionStatuses.PENDING, AgentSessionStatuses.FAILED],
          }
        )
        if (!session) {
          return { status: "skipped" as const, sessionId: null, reason: "failed to resume session" }
        }
        return { status: "ready" as const, session }
      }
    }

    const session = await AgentSessionRepository.insertRunningOrSkip(db, {
      id: sessionId(),
      workspaceId,
      streamId,
      personaId,
      triggerMessageId,
      serverId,
      initialSequence,
      triggerMessageRevision,
      supersedesSessionId,
    })

    if (!session) {
      logger.info({ streamId, personaId }, "Persona already running on stream, skipping")
      return { status: "skipped" as const, sessionId: null, reason: "persona already running on stream" }
    }

    const streamEvent = await StreamEventRepository.insert(db, {
      id: eventId(),
      workspaceId,
      streamId,
      eventType: "agent_session:started",
      payload: {
        sessionId: session.id,
        personaId,
        personaName,
        triggerMessageId,
        rerunContext: rerunContext ?? null,
        startedAt: session.createdAt.toISOString(),
      },
      actorId: personaId,
      actorType: "persona",
    })
    await OutboxRepository.insert(db, "agent_session:started", {
      workspaceId,
      streamId,
      rootStreamId,
      event: streamEvent,
    })

    return { status: "ready" as const, session }
  })

  if (setupResult.status === "skipped") {
    return setupResult
  }

  const { session } = setupResult

  let heartbeatInterval: ReturnType<typeof setInterval> | undefined
  let attemptRoute: string | null = null

  try {
    heartbeatInterval = setInterval(async () => {
      try {
        await AgentSessionRepository.updateHeartbeat(pool, workspaceId, session.id)
      } catch (err) {
        logger.warn({ err, sessionId: session.id }, "Heartbeat update failed")
      }
    }, 15_000)

    const { messagesSent, sentMessageIds, lastSeenSequence, transcript } = await work(session, pool, (route) => {
      attemptRoute = route
    })

    let completionCommitted = false
    try {
      await withTransaction(pool, async (db) => {
        const completed = await AgentSessionRepository.completeSession(db, workspaceId, session.id, {
          lastSeenSequence,
          responseMessageId: sentMessageIds[0] ?? null,
          sentMessageIds,
          transcript,
        })

        if (!completed) {
          logger.info({ sessionId: session.id }, "Session already terminated before completion")
          return
        }

        const steps = await AgentSessionRepository.findStepsBySession(db, workspaceId, session.id)
        const completedAt = completed.completedAt ?? new Date()
        const duration = completedAt.getTime() - session.createdAt.getTime()

        const streamEvent = await StreamEventRepository.insert(db, {
          id: eventId(),
          workspaceId,
          streamId,
          eventType: "agent_session:completed",
          payload: {
            sessionId: session.id,
            stepCount: steps.length,
            messageCount: messagesSent,
            duration,
            effects: collectSessionEffects(steps),
            completedAt: completedAt.toISOString(),
          },
          actorId: personaId,
          actorType: "persona",
        })
        await OutboxRepository.insert(db, "agent_session:completed", {
          workspaceId,
          streamId,
          rootStreamId,
          event: streamEvent,
        })
        if (messagesSent > 0 && onCompletedWithMessages) await onCompletedWithMessages(db, completedAt)
        completionCommitted = true
      })
    } catch (err) {
      logger.error({ err, sessionId: session.id }, "Failed to complete session, orphan cleanup will recover")
      throw err
    }

    if (!completionCommitted) {
      const latestSession = await AgentSessionRepository.findById(pool, workspaceId, session.id)
      if (
        latestSession?.status === AgentSessionStatuses.DELETED ||
        latestSession?.status === AgentSessionStatuses.SUPERSEDED
      ) {
        return {
          status: "skipped" as const,
          sessionId: latestSession.id,
          reason: `session ${latestSession.status} before completion`,
        }
      }

      return {
        status: "skipped" as const,
        sessionId: session.id,
        reason: "session terminated before completion",
      }
    }

    logger.info({ sessionId: session.id, messagesSent, sentMessageIds }, "Session completed")

    return {
      status: "completed" as const,
      sessionId: session.id,
      messagesSent,
      sentMessageIds,
      lastSeenSequence,
    }
  } catch (err) {
    logger.error({ err, sessionId: session.id }, "Session failed")

    const latestSession = await AgentSessionRepository.findById(pool, workspaceId, session.id)
    if (
      latestSession?.status === AgentSessionStatuses.DELETED ||
      latestSession?.status === AgentSessionStatuses.SUPERSEDED
    ) {
      return {
        status: "skipped" as const,
        sessionId: latestSession.id,
        reason: `session ${latestSession.status}`,
      }
    }

    const errorCode =
      typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : null
    const authorityDenial = errorCode === "STREAM_READ_ONLY" || errorCode === "STREAM_NOT_FOUND"
    const providerFailedRoute = isProviderCallError(err) ? attemptRoute : null
    const firstProviderFailure = providerFailedRoute !== null && session.providerFailedRoute === null
    const retryable =
      !authorityDenial &&
      !(err instanceof AISpendDeniedError) &&
      !(APICallError.isInstance(err) && err.isRetryable === false && !firstProviderFailure)
    const willRetry = retryable && attempt !== undefined && maxAttempts !== undefined && attempt + 1 < maxAttempts

    await withTransaction(pool, async (db) => {
      const failed = await AgentSessionRepository.updateStatus(
        db,
        workspaceId,
        session.id,
        AgentSessionStatuses.FAILED,
        {
          error: String(err),
          providerFailedRoute,
        }
      )
      if (failed) {
        const steps = await AgentSessionRepository.findStepsBySession(db, workspaceId, session.id)

        if (willRetry) {
          const streamEvent = await StreamEventRepository.insert(db, {
            id: eventId(),
            workspaceId,
            streamId,
            eventType: "agent_session:interrupted",
            payload: {
              sessionId: session.id,
              stepCount: steps.length,
              attempt: attempt!,
              maxAttempts: maxAttempts!,
              error: String(err),
              effects: collectSessionEffects(steps),
              interruptedAt: new Date().toISOString(),
            },
            actorId: personaId,
            actorType: "persona",
          })
          await OutboxRepository.insert(db, "agent_session:interrupted", {
            workspaceId,
            streamId,
            rootStreamId,
            event: streamEvent,
          })
        } else {
          if (onTerminalFailure) await onTerminalFailure(db, String(err))
          const streamEvent = await StreamEventRepository.insert(db, {
            id: eventId(),
            workspaceId,
            streamId,
            eventType: "agent_session:failed",
            payload: {
              sessionId: session.id,
              stepCount: steps.length,
              error: String(err),
              traceId: session.id,
              effects: collectSessionEffects(steps),
              failedAt: new Date().toISOString(),
              ...(err instanceof AISpendDeniedError && { spendDenial: err.reason }),
            },
            actorId: personaId,
            actorType: "persona",
          })
          await OutboxRepository.insert(db, "agent_session:failed", {
            workspaceId,
            streamId,
            rootStreamId,
            event: streamEvent,
          })
        }
      }
    }).catch((e) => logger.error({ err: e }, "Failed to mark session as failed"))

    return { status: "failed" as const, sessionId: session.id, willRetry, retryable }
  } finally {
    if (heartbeatInterval) clearInterval(heartbeatInterval)
  }
}
