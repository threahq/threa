import { logger as baseLogger } from "@threahq/agent-runtime/logger"
import { INTERNAL_API_KEY_HEADER } from "@threahq/types"
import type { EnclaveConfig } from "./config"
import type { EnclaveKeyPair } from "./keystore"

const logger = baseLogger.child({ name: "enclave-heartbeat" })

export interface Heartbeat {
  stop: () => void
}

export function startHeartbeat(
  config: EnclaveConfig,
  keyPair: EnclaveKeyPair,
  onReregisterNeeded: () => Promise<void>
): Heartbeat {
  const timer = setInterval(async () => {
    try {
      const res = await fetch(`${config.backendBaseUrl}/internal/enclave-runtimes/heartbeat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [INTERNAL_API_KEY_HEADER]: config.internalApiKey,
        },
        body: JSON.stringify({ keyId: keyPair.keyId }),
      })
      if (res.status === 404) {
        logger.warn({ keyId: keyPair.keyId }, "Heartbeat: row tombstoned, re-registering")
        await onReregisterNeeded()
        return
      }
      if (!res.ok) {
        logger.warn({ status: res.status }, "Heartbeat returned non-ok status")
      }
    } catch (err) {
      logger.warn({ err }, "Heartbeat request failed")
    }
  }, config.heartbeatIntervalMs)

  return {
    stop: () => clearInterval(timer),
  }
}
