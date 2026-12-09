import { logger as baseLogger } from "@threahq/agent-runtime/logger"
import { INTERNAL_API_KEY_HEADER } from "@threahq/types"
import type { EnclaveConfig } from "./config"
import type { EnclaveKeyPair } from "./keystore"

const logger = baseLogger.child({ name: "enclave-register" })

export async function registerWithBackend(config: EnclaveConfig, keyPair: EnclaveKeyPair): Promise<void> {
  const res = await fetch(`${config.backendBaseUrl}/internal/enclave-runtimes/register-key`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [INTERNAL_API_KEY_HEADER]: config.internalApiKey,
    },
    body: JSON.stringify({
      instanceId: keyPair.instanceId,
      keyId: keyPair.keyId,
      publicKey: keyPair.publicKeyBase64,
    }),
  })

  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`Enclave registration failed (${res.status}): ${body}`)
  }
  logger.info({ instanceId: keyPair.instanceId, keyId: keyPair.keyId }, "Enclave registered with backend")
}

export async function revokeWithBackend(config: EnclaveConfig, keyPair: EnclaveKeyPair): Promise<void> {
  try {
    await fetch(`${config.backendBaseUrl}/internal/enclave-runtimes/revoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [INTERNAL_API_KEY_HEADER]: config.internalApiKey,
      },
      body: JSON.stringify({ keyId: keyPair.keyId }),
    })
    logger.info({ keyId: keyPair.keyId }, "Enclave revoked with backend")
  } catch (err) {
    logger.warn({ err, keyId: keyPair.keyId }, "Enclave revoke failed (non-fatal — staleness will tombstone)")
  }
}
