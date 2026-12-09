import { AgentSessionStatuses } from "@threahq/types"
import type { MemoServiceLike } from "@threahq/memory"
import type { Pool } from "pg"
import { findMemoryModeStream, isMemoryAutomationOn } from "@threahq/record"
import { AgentSessionRepository } from "./session-repository"
import { buildSessionDigest } from "./session-digest"
import { logger } from "../../lib/logger"

export interface ReflectiveCaptureServiceDeps {
  pool: Pool
  memoService: MemoServiceLike
}

export class ReflectiveCaptureService {
  constructor(private readonly deps: ReflectiveCaptureServiceDeps) {}

  async capture(params: { workspaceId: string; sessionId: string }): Promise<{ captured: number }> {
    const { workspaceId, sessionId } = params
    const { pool, memoService } = this.deps

    const session = await AgentSessionRepository.findById(pool, workspaceId, sessionId)
    if (!session) {
      logger.debug({ sessionId }, "reflective capture skipped — session not found")
      return { captured: 0 }
    }
    if (session.status !== AgentSessionStatuses.COMPLETED) {
      return { captured: 0 }
    }
    if (session.reflectiveCapturedAt !== null) {
      return { captured: 0 }
    }

    const memoryModeStream = await findMemoryModeStream(pool, workspaceId, session.streamId)
    if (!isMemoryAutomationOn(memoryModeStream)) {
      await AgentSessionRepository.setReflectiveCaptured(pool, workspaceId, sessionId, new Date())
      logger.debug({ sessionId, streamId: session.streamId }, "reflective capture skipped — memory automation off")
      return { captured: 0 }
    }

    const digest = await buildSessionDigest(pool, session)
    if (!digest || !digest.hasResearch || !digest.anchorMessageId) {
      await AgentSessionRepository.setReflectiveCaptured(pool, workspaceId, sessionId, new Date())
      logger.debug({ sessionId }, "reflective capture skipped — no research residue to capture")
      return { captured: 0 }
    }

    const claimed = await AgentSessionRepository.setReflectiveCaptured(pool, workspaceId, sessionId, new Date())
    if (!claimed) {
      logger.debug({ sessionId }, "reflective capture skipped — already claimed")
      return { captured: 0 }
    }

    try {
      const result = await memoService.captureSessionReflection({
        workspaceId,
        streamId: session.streamId,
        sessionId,
        digest: digest.text,
        anchorMessageId: digest.anchorMessageId,
        participantIds: digest.participantUserIds,
        citedStreamIds: digest.citedStreamIds,
        citedMessageIds: digest.citedMessageIds,
        requiresBrowse: digest.requiresBrowse,
      })
      logger.info({ sessionId, workspaceId, ...result }, "reflective capture processed")
      return { captured: result.captured }
    } catch (err) {
      await AgentSessionRepository.clearReflectiveCaptured(pool, workspaceId, sessionId).catch((clearErr) =>
        logger.error({ sessionId, err: clearErr }, "reflective capture — failed to release claim after error")
      )
      throw err
    }
  }
}
