import { AgentSessionStatuses } from "@threahq/types"
import { timingSafeEqual } from "node:crypto"
import { HttpError } from "@threahq/backend-common"
import { hashCallbackToken } from "./callback-token"
import { type AgentSession } from "./session-repository"

function assertSessionStatus(
  session: AgentSession | null,
  allowed: readonly AgentSession["status"][]
): asserts session is AgentSession {
  if (!session) throw new HttpError("Session not found", { status: 404, code: "SESSION_NOT_FOUND" })
  if (!allowed.includes(session.status)) {
    throw new HttpError("Session is not running", { status: 409, code: "SESSION_NOT_RUNNING" })
  }
}

export function assertSessionRunning(session: AgentSession | null): asserts session is AgentSession {
  assertSessionStatus(session, [AgentSessionStatuses.RUNNING])
}

export function assertSessionRunningOrCompleted(session: AgentSession | null): asserts session is AgentSession {
  assertSessionStatus(session, [AgentSessionStatuses.RUNNING, AgentSessionStatuses.COMPLETED])
}

export function assertSessionRunningOrFailed(session: AgentSession | null): asserts session is AgentSession {
  assertSessionStatus(session, [AgentSessionStatuses.RUNNING, AgentSessionStatuses.FAILED])
}

export function assertSessionRunningOrCompletedOrFailed(session: AgentSession | null): asserts session is AgentSession {
  assertSessionStatus(session, [
    AgentSessionStatuses.RUNNING,
    AgentSessionStatuses.COMPLETED,
    AgentSessionStatuses.FAILED,
  ])
}

export function verifyCallbackToken(
  session: Pick<AgentSession, "callbackTokenHash">,
  presented: string | undefined
): void {
  if (!presented) {
    throw new HttpError("Missing callback token", { status: 403, code: "CALLBACK_TOKEN_MISSING" })
  }
  const expected = session.callbackTokenHash
  const presentedHash = Buffer.from(hashCallbackToken(presented))
  if (!expected || !timingSafeEqual(presentedHash, Buffer.from(expected))) {
    throw new HttpError("Callback token mismatch", { status: 403, code: "CALLBACK_TOKEN_MISMATCH" })
  }
}

export function assertReplyKeyGeneration(
  session: Pick<AgentSession, "replyKeyGeneration">,
  envelope: { keyGeneration: number } | undefined
): void {
  if (!envelope || session.replyKeyGeneration == null) return
  if (envelope.keyGeneration !== session.replyKeyGeneration) {
    throw new HttpError(
      `Sealed payload uses key generation ${envelope.keyGeneration}; this session seals under ${session.replyKeyGeneration}`,
      { status: 400, code: "E2E_WRONG_KEY_GENERATION" }
    )
  }
}
