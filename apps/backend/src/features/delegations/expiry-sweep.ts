import { logger } from "../../lib/logger"
import { DELEGATION_EXPIRY_SWEEP_INTERVAL_MS } from "./config"
import type { DelegationService } from "./service"

export interface DelegationExpirySweep {
  start(): void
  stop(): void
}

export function createDelegationExpirySweep(
  delegationService: DelegationService,
  options: { intervalMs?: number } = {}
): DelegationExpirySweep {
  const { intervalMs = DELEGATION_EXPIRY_SWEEP_INTERVAL_MS } = options

  let timer: ReturnType<typeof setInterval> | null = null

  const sweep = async () => {
    try {
      await delegationService.reopenLapsedClaims()
    } catch (err) {
      logger.error({ err }, "Error during delegation expiry sweep")
    }
  }

  return {
    start() {
      if (timer) return
      logger.info({ intervalMs }, "Starting delegation expiry sweep")
      timer = setInterval(sweep, intervalMs)
      sweep()
    },

    stop() {
      if (timer) {
        clearInterval(timer)
        timer = null
        logger.info("Stopped delegation expiry sweep")
      }
    },
  }
}
