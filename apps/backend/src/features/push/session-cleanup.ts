import { SESSION_EXPIRY_WINDOW_MS, type PushService } from "./service"
import { logger } from "../../lib/logger"
import { safeErrorCode } from "../../lib/errors"

export interface PushSessionCleanup {
  start(): void
  stop(): void
}

export function createPushSessionCleanup(
  pushService: PushService,
  options: {
    intervalMs?: number
    maxAgeMs?: number
  } = {}
): PushSessionCleanup {
  const { intervalMs = 60 * 60 * 1000, maxAgeMs = SESSION_EXPIRY_WINDOW_MS } = options

  let timer: ReturnType<typeof setInterval> | null = null

  const cleanup = async () => {
    try {
      const deleted = await pushService.cleanupStaleSessions(maxAgeMs)
      if (deleted > 0) {
        logger.info({ deleted }, "Cleaned up stale push user sessions")
      }
    } catch (err) {
      logger.warn({ err }, "Failed to clean up stale push user sessions")
    }
    try {
      const deleted = await pushService.cleanupExpiredDeliveries()
      if (deleted > 0) {
        logger.info({ deleted }, "Cleaned up expired push delivery plans")
      }
    } catch (err) {
      logger.warn({ errorCode: safeErrorCode(err) }, "Failed to clean up expired push delivery plans")
    }
    try {
      const deleted = await pushService.cleanupExpiredReceipts()
      if (deleted > 0) {
        logger.info({ deleted }, "Cleaned up expired push receipts")
      }
    } catch (err) {
      logger.warn({ errorCode: safeErrorCode(err) }, "Failed to clean up expired push receipts")
    }
  }

  return {
    start() {
      if (timer) return
      timer = setInterval(cleanup, intervalMs)
    },

    stop() {
      if (timer) {
        clearInterval(timer)
        timer = null
      }
    },
  }
}
