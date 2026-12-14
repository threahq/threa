import { createHash } from "crypto"
import type { Pool } from "pg"
import { HttpError, opaqueToken, openJson, sealJson, type JobHandler, type SealContext } from "@threahq/backend-common"
import type { PublicApiIdempotencySweepJobData } from "../../lib/queue"
import { logger } from "../../lib/logger"
import { IdempotencyKeyRepository, type IdempotencyKeyRef } from "./idempotency-repository"

const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60
const IDEMPOTENCY_LEASE_SECONDS = 60
const SWEEP_BATCH_SIZE = 1_000
const SWEEP_MAX_BATCHES = 50

const RETRYABLE_ERROR_CODES: ReadonlySet<string> = new Set(["APPROVAL_REQUIRED", "APPROVAL_INVALID"])

interface IdempotentRequest {
  workspaceId: string
  credential: string
  key: string
  credentialSecret: string
  fingerprint: string
}

interface IdempotentOutcome {
  status: number
  location: string | null
  body: unknown
}

type IdempotencyStart = { kind: "run"; claimToken: string } | { kind: "replay"; outcome: IdempotentOutcome }

function keyRef(request: IdempotentRequest): IdempotencyKeyRef {
  return {
    workspaceId: request.workspaceId,
    credential: request.credential,
    keyHash: createHash("sha256").update(request.key).digest("hex"),
  }
}

function sealContext(request: IdempotentRequest, ref: IdempotencyKeyRef): SealContext {
  return {
    secret: `${request.credentialSecret}\n${request.key}`,
    keyLabel: "public-api-idempotent-response",
    aad: [ref.workspaceId, ref.credential, ref.keyHash],
  }
}

function isFinalOutcome(outcome: IdempotentOutcome): boolean {
  if (outcome.status >= 500 || outcome.status === 429) return false
  const code = (outcome.body as { code?: unknown } | null)?.code
  return !(outcome.status === 403 && typeof code === "string" && RETRYABLE_ERROR_CODES.has(code))
}

export class IdempotencyService {
  private readonly pool: Pool

  constructor(deps: { pool: Pool }) {
    this.pool = deps.pool
  }

  async start(request: IdempotentRequest): Promise<IdempotencyStart> {
    const ref = keyRef(request)
    const claimToken = opaqueToken()
    const claimed = await IdempotencyKeyRepository.claim(this.pool, {
      ...ref,
      fingerprint: request.fingerprint,
      claimToken,
      leaseSeconds: IDEMPOTENCY_LEASE_SECONDS,
      ttlSeconds: IDEMPOTENCY_TTL_SECONDS,
    })
    if (claimed) return { kind: "run", claimToken }

    const existing = await IdempotencyKeyRepository.find(this.pool, ref)
    if (existing && existing.fingerprint !== request.fingerprint) {
      throw new HttpError("This Idempotency-Key was already used for a different request", {
        status: 422,
        code: "IDEMPOTENCY_KEY_REUSED",
      })
    }
    if (!existing?.completed || !existing.response) {
      throw new HttpError("A request with this Idempotency-Key is still running; retry shortly", {
        status: 409,
        code: "IDEMPOTENCY_KEY_IN_PROGRESS",
      })
    }
    return { kind: "replay", outcome: openJson<IdempotentOutcome>(sealContext(request, ref), existing.response) }
  }

  async finish(request: IdempotentRequest, claimToken: string, outcome: IdempotentOutcome): Promise<void> {
    const ref = keyRef(request)
    if (!isFinalOutcome(outcome)) {
      await IdempotencyKeyRepository.release(this.pool, { ...ref, claimToken })
      return
    }
    await IdempotencyKeyRepository.complete(this.pool, {
      ...ref,
      claimToken,
      response: sealJson(sealContext(request, ref), outcome),
      ttlSeconds: IDEMPOTENCY_TTL_SECONDS,
    })
  }

  async deleteExpired(): Promise<number> {
    let total = 0
    for (let batch = 0; batch < SWEEP_MAX_BATCHES; batch++) {
      const deleted = await IdempotencyKeyRepository.deleteExpired(this.pool, { limit: SWEEP_BATCH_SIZE })
      total += deleted
      if (deleted < SWEEP_BATCH_SIZE) break
    }
    return total
  }
}

export function createIdempotencySweepWorker(deps: {
  idempotencyService: IdempotencyService
}): JobHandler<PublicApiIdempotencySweepJobData> {
  return async () => {
    const deleted = await deps.idempotencyService.deleteExpired()
    if (deleted > 0) logger.info({ deleted }, "Deleted expired public API idempotency keys")
  }
}
