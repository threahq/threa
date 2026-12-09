import * as fs from "fs"
import {
  base64ToBytes,
  bytesToBase64,
  exportPrivateKey,
  exportPublicKey,
  generateKeyPair,
  importRecipientPrivateKey,
} from "@threahq/crypto"
import { logger as baseLogger } from "@threahq/agent-runtime/logger"
import { mintEnclaveInstanceId, mintEnclaveKeyId } from "./ids"

const logger = baseLogger.child({ name: "enclave-keystore" })

export interface EnclaveKeyPair {
  instanceId: string
  keyId: string
  publicKeyBase64: string
  publicKey: Uint8Array
  privateKey: CryptoKey
}

interface PersistedKey {
  instanceId: string
  keyId: string
  publicKey: string
  privateKey: string
}

export async function createEnclaveKeyPair(): Promise<EnclaveKeyPair> {
  const persistPath = process.env.ENCLAVE_KEY_PERSIST_PATH

  if (persistPath) {
    const loaded = await loadPersistedKey(persistPath)
    if (loaded) {
      logger.warn({ keyId: loaded.keyId, persistPath }, "Loaded persisted EIK (dev) — key is NOT ephemeral")
      return loaded
    }
  }

  const pair = await generateKeyPair()
  const publicKey = await exportPublicKey(pair.publicKey)
  const keyPair: EnclaveKeyPair = {
    instanceId: mintEnclaveInstanceId(),
    keyId: mintEnclaveKeyId(),
    publicKeyBase64: bytesToBase64(publicKey),
    publicKey,
    privateKey: pair.privateKey,
  }

  if (persistPath) {
    await savePersistedKey(persistPath, keyPair, pair.privateKey)
    logger.warn({ keyId: keyPair.keyId, persistPath }, "Persisted a fresh EIK (dev) — key is NOT ephemeral")
  }

  return keyPair
}

async function loadPersistedKey(persistPath: string): Promise<EnclaveKeyPair | null> {
  if (!fs.existsSync(persistPath)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(persistPath, "utf-8")) as PersistedKey
    const publicKey = base64ToBytes(parsed.publicKey)
    const privateKey = await importRecipientPrivateKey(base64ToBytes(parsed.privateKey))
    return {
      instanceId: parsed.instanceId,
      keyId: parsed.keyId,
      publicKeyBase64: parsed.publicKey,
      publicKey,
      privateKey,
    }
  } catch (err) {
    logger.warn({ err, persistPath }, "Failed to load persisted EIK; generating a fresh one")
    return null
  }
}

async function savePersistedKey(persistPath: string, keyPair: EnclaveKeyPair, privateKey: CryptoKey): Promise<void> {
  const privateBytes = await exportPrivateKey(privateKey)
  const record: PersistedKey = {
    instanceId: keyPair.instanceId,
    keyId: keyPair.keyId,
    publicKey: keyPair.publicKeyBase64,
    privateKey: bytesToBase64(privateBytes),
  }
  fs.writeFileSync(persistPath, JSON.stringify(record), { mode: 0o600 })
}
