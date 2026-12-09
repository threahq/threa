import { logger } from "../../lib/logger"
import { DECISION_EXPIRY_SWEEP_INTERVAL_MS } from "./config"
import type { DecisionService } from "./service"

export interface DecisionExpirySweep {
  start(): void
  stop(): void
}

export function createDecisionExpirySweep(
  decisionService: DecisionService,
  options: { intervalMs?: number } = {}
): DecisionExpirySweep {
  const { intervalMs = DECISION_EXPIRY_SWEEP_INTERVAL_MS } = options

  let timer: ReturnType<typeof setInterval> | null = null

  const sweep = async () => {
    try {
      await decisionService.expireDue()
    } catch (err) {
      logger.error({ err }, "Error during decision expiry sweep")
    }
  }

  return {
    start() {
      if (timer) return
      logger.info({ intervalMs }, "Starting decision expiry sweep")
      timer = setInterval(sweep, intervalMs)
      sweep()
    },

    stop() {
      if (timer) {
        clearInterval(timer)
        timer = null
        logger.info("Stopped decision expiry sweep")
      }
    },
  }
}
