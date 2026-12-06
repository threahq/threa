import { createHmac, timingSafeEqual } from "crypto"
import { openJson, sealJson, type SealContext, type SealedJson } from "@threahq/backend-common"
import type { WorkspaceIntegrationProvider } from "@threahq/types"
export { extractWorkspaceIdFromGithubInstallState } from "@threahq/backend-common"

// Bounds replay if a state value leaks (referer, history, logs) while still
// covering the GitHub install flow, including org admin approval.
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

function createInstallState(secret: string, domain: string, workspaceId: string, nowMs: number): string {
  const payload = `${workspaceId}.${nowMs}`
  return `${payload}.${signStatePayload(secret, domain, payload)}`
}

function verifyInstallState(
  secret: string,
  domain: string,
  providerLabel: string,
  state: string,
  nowMs: number
): { workspaceId: string } {
  const [workspaceId, issuedAtRaw, signature] = state.split(".")
  if (!workspaceId || !issuedAtRaw || !signature) {
    throw new Error(`Malformed ${providerLabel} install state`)
  }

  const payload = `${workspaceId}.${issuedAtRaw}`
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

  return { workspaceId }
}

const GITHUB_STATE_DOMAIN = "github-install-state"
const LINEAR_STATE_DOMAIN = "linear-install-state"

export function createGithubInstallState(secret: string, workspaceId: string, nowMs = Date.now()): string {
  return createInstallState(secret, GITHUB_STATE_DOMAIN, workspaceId, nowMs)
}

export function verifyGithubInstallState(secret: string, state: string, nowMs = Date.now()): { workspaceId: string } {
  return verifyInstallState(secret, GITHUB_STATE_DOMAIN, "GitHub", state, nowMs)
}

export function createLinearInstallState(secret: string, workspaceId: string, nowMs = Date.now()): string {
  return createInstallState(secret, LINEAR_STATE_DOMAIN, workspaceId, nowMs)
}

export function verifyLinearInstallState(secret: string, state: string, nowMs = Date.now()): { workspaceId: string } {
  return verifyInstallState(secret, LINEAR_STATE_DOMAIN, "Linear", state, nowMs)
}
