import type { VoiceTranscriptionService } from "./service"
import { logger } from "../../lib/logger"

export interface VoiceSessionSweeper {
  start(): void
  stop(): void
}

export function createVoiceSessionSweeper(
  voiceTranscriptionService: VoiceTranscriptionService,
  options: { intervalMs?: number } = {}
): VoiceSessionSweeper {
  const { intervalMs = 60_000 } = options
  let timer: ReturnType<typeof setInterval> | null = null

  const sweep = async () => {
    try {
      const expired = await voiceTranscriptionService.expireStaleSessions()
      if (expired > 0) logger.info({ expired }, "Expired stale voice sessions")
    } catch (err) {
      logger.warn({ err }, "Voice session expiry sweep failed")
    }
  }

  return {
    start() {
      if (timer) return
      timer = setInterval(sweep, intervalMs)
      void sweep()
    },

    stop() {
      if (timer) {
        clearInterval(timer)
        timer = null
      }
    },
  }
}
