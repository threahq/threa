import { logger } from "../../lib/logger"
import { SUBAGENT_EXPIRY_SWEEP_INTERVAL_MS } from "./config"
import type { SubagentService } from "./service"

export interface SubagentExpirySweep {
  start(): void
  stop(): void
}

export function createSubagentExpirySweep(
  subagentService: SubagentService,
  options: { intervalMs?: number } = {}
): SubagentExpirySweep {
  const { intervalMs = SUBAGENT_EXPIRY_SWEEP_INTERVAL_MS } = options

  let timer: ReturnType<typeof setInterval> | null = null

  const sweep = async () => {
    try {
      await subagentService.expireIdleRuns()
    } catch (err) {
      logger.error({ err }, "Error during subagent expiry sweep")
    }
  }

  return {
    start() {
      if (timer) return
      logger.info({ intervalMs }, "Starting subagent expiry sweep")
      timer = setInterval(sweep, intervalMs)
      sweep()
    },

    stop() {
      if (timer) {
        clearInterval(timer)
        timer = null
        logger.info("Stopped subagent expiry sweep")
      }
    },
  }
}
