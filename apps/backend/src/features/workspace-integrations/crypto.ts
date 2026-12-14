import { createHmac, randomBytes, timingSafeEqual } from "crypto"
import { openJson, sealJson, type SealContext, type SealedJson } from "@threahq/backend-common"
import type { WorkspaceIntegrationProvider } from "@threahq/types"

const MAX_STATE_AGE_MS = 10 * 60 * 1000

export interface EncryptionContext {
  workspaceId: string
  provider: WorkspaceIntegrationProvider
}

function sealContext(secret: string, context: EncryptionContext): SealContext {
  return { secret, keyLabel: "workspace-integration-credentials", aad: [context.workspaceId, context.provider] }
}

export function encryptJson(secret: string, value: unknown, context: EncryptionContext): SealedJson {
  return sealJson(sealContext(secret, context), value)
}

export function decryptJson<T>(secret: string, payload: Record<string, unknown>, context: EncryptionContext): T {
  return openJson<T>(sealContext(secret, context), payload)
}

function signStatePayload(secret: string, domain: string, payload: string): string {
  return createHmac("sha256", secret).update(`${domain}:${payload}`).digest("hex")
}

export interface InstallStateClaims {
  workspaceId: string
  userId: string
}

function createInstallState(secret: string, domain: string, claims: InstallStateClaims, nowMs: number): string {
  const nonce = randomBytes(16).toString("hex")
  const payload = `${claims.workspaceId}.${claims.userId}.${nonce}.${nowMs}`
  return `${payload}.${signStatePayload(secret, domain, payload)}`
}

function verifyInstallState(
  secret: string,
  domain: string,
  providerLabel: string,
  state: string,
  nowMs: number
): InstallStateClaims {
  const parts = state.split(".")
  const [workspaceId, userId, nonce, issuedAtRaw, signature] = parts
  if (parts.length !== 5 || !workspaceId || !userId || !nonce || !issuedAtRaw || !signature) {
    throw new Error(`Malformed ${providerLabel} install state`)
  }

  const payload = `${workspaceId}.${userId}.${nonce}.${issuedAtRaw}`
  const expectedSignature = signStatePayload(secret, domain, payload)
  const expectedBuffer = Buffer.from(expectedSignature, "utf8")
  const providedBuffer = Buffer.from(signature, "utf8")
  if (expectedBuffer.length !== providedBuffer.length || !timingSafeEqual(expectedBuffer, providedBuffer)) {
    throw new Error(`Invalid ${providerLabel} install state signature`)
  }

  const issuedAtMs = Number.parseInt(issuedAtRaw, 10)
  if (!Number.isFinite(issuedAtMs)) {
    throw new Error(`Malformed ${providerLabel} install state timestamp`)
  }

  if (nowMs - issuedAtMs > MAX_STATE_AGE_MS) {
    throw new Error(`${providerLabel} install state has expired`)
  }

  return { workspaceId, userId }
}

const GITHUB_STATE_DOMAIN = "github-install-state"
const LINEAR_STATE_DOMAIN = "linear-install-state"

export function createGithubInstallState(secret: string, claims: InstallStateClaims, nowMs = Date.now()): string {
  return createInstallState(secret, GITHUB_STATE_DOMAIN, claims, nowMs)
}

export function verifyGithubInstallState(secret: string, state: string, nowMs = Date.now()): InstallStateClaims {
  return verifyInstallState(secret, GITHUB_STATE_DOMAIN, "GitHub", state, nowMs)
}

export function createLinearInstallState(secret: string, claims: InstallStateClaims, nowMs = Date.now()): string {
  return createInstallState(secret, LINEAR_STATE_DOMAIN, claims, nowMs)
}

export function verifyLinearInstallState(secret: string, state: string, nowMs = Date.now()): InstallStateClaims {
  return verifyInstallState(secret, LINEAR_STATE_DOMAIN, "Linear", state, nowMs)
}
