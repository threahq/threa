import { logger as baseLogger } from "@threahq/agent-runtime/logger"
import {
  ENCLAVE_CLAIM_REQUEST_TIMEOUT_MS,
  INTERNAL_API_KEY_HEADER,
  type EnclaveSessionAssignment,
} from "@threahq/types"
import type { EnclaveConfig } from "./config"
import type { EnclaveKeyPair } from "./keystore"
import { sessionAssignmentSchema } from "./assignment"

const logger = baseLogger.child({ name: "enclave-claim-loop" })

const CLAIM_TIMEOUT_MS = ENCLAVE_CLAIM_REQUEST_TIMEOUT_MS

export interface ClaimLoop {
  stop: () => void
}

export interface ClaimLoopDeps {
  config: EnclaveConfig
  keyPair: EnclaveKeyPair
  inFlight: Set<string>
  runSession: (assignment: EnclaveSessionAssignment) => Promise<void>
}

export async function claimOnce(deps: ClaimLoopDeps): Promise<{ claimed: boolean }> {
  const { config, keyPair, inFlight, runSession } = deps

  if (inFlight.size >= config.maxConcurrentSessions) {
    logger.debug(
      { inFlight: inFlight.size, max: config.maxConcurrentSessions },
      "At concurrency ceiling; deferring claim to the next idle poll"
    )
    return { claimed: false }
  }

  const res = await fetch(`${config.backendBaseUrl}/internal/enclave-runtimes/claims`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [INTERNAL_API_KEY_HEADER]: config.internalApiKey,
    },
    body: JSON.stringify({ keyId: keyPair.keyId, waitMs: config.claimLongPollMs }),
    signal: AbortSignal.timeout(CLAIM_TIMEOUT_MS),
  })
  if (res.status === 204) return { claimed: false }
  if (res.status === 404) {
    logger.warn({ keyId: keyPair.keyId }, "Claim poll: runtime not registered; awaiting heartbeat re-registration")
    return { claimed: false }
  }
  if (res.status !== 200) {
    logger.warn({ status: res.status }, "Claim poll returned unexpected status")
    return { claimed: false }
  }

  const body = (await res.json()) as { assignment?: unknown }
  const parsed = sessionAssignmentSchema.safeParse(body.assignment)
  if (!parsed.success) {
    logger.error({ issues: parsed.error.issues.slice(0, 5) }, "Claim poll returned an invalid assignment")
    return { claimed: false }
  }
  const assignment = parsed.data

  if (inFlight.has(assignment.sessionId)) return { claimed: true }

  inFlight.add(assignment.sessionId)
  void runSession(assignment)
    .catch((err) => {
      const errorName = err instanceof Error ? err.name : typeof err
      logger.error({ errorName, sessionId: assignment.sessionId }, "Enclave session runner threw")
    })
    .finally(() => inFlight.delete(assignment.sessionId))
  return { claimed: true }
}

export function startClaimLoop(deps: ClaimLoopDeps): ClaimLoop {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const tick = async () => {
    const startedAt = Date.now()
    let claimed = false
    try {
      claimed = (await claimOnce(deps)).claimed
    } catch (err) {
      logger.warn({ err }, "Claim poll failed")
    }
    if (stopped) return
    const elapsed = Date.now() - startedAt
    const delay = claimed ? 0 : Math.max(0, deps.config.claimPollIntervalMs - elapsed)
    timer = setTimeout(() => void tick(), delay)
  }

  logger.info({ intervalMs: deps.config.claimPollIntervalMs }, "Enclave claim loop started")
  void tick()

  return {
    stop: () => {
      stopped = true
      if (timer) clearTimeout(timer)
    },
  }
}
