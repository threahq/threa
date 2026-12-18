import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { APICallError } from "ai"
import type { Pool } from "pg"
import { setupTestDatabase } from "./setup"
import { AgentSessionRepository, withCompanionSession, type AgentSession } from "../../src/features/agents"
import { messageId, personaId, streamId, workspaceId } from "../../src/lib/id"

const SONNET = "openrouter:anthropic/claude-sonnet-4.6"
const HAIKU = "openrouter:anthropic/claude-haiku-5.5"

function providerError(isRetryable: boolean): APICallError {
  return new APICallError({
    message: "provider unavailable",
    url: "https://provider.example/v1/chat",
    requestBodyValues: {},
    statusCode: isRetryable ? 503 : 400,
    isRetryable,
  })
}

describe("a session attempt that fails on a model provider", () => {
  const testWorkspaceId = workspaceId()
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  function sessionAttempts() {
    const ids = { triggerMessageId: messageId(), streamId: streamId(), personaId: personaId() }
    return (attempt: number, run: (session: AgentSession, reportTurnModel: (model: string) => void) => never) => {
      let received: AgentSession | null = null
      const result = withCompanionSession(
        {
          pool,
          ...ids,
          personaName: "Ariadne",
          workspaceId: testWorkspaceId,
          serverId: "test-server",
          initialSequence: 1n,
          attempt,
          maxAttempts: 5,
        },
        async (session, _db, reportTurnModel) => {
          received = session
          return run(session, reportTurnModel)
        }
      )
      return result.then((outcome) => ({ outcome, received: received as AgentSession | null }))
    }
  }

  async function recordedModel(sessionId: string): Promise<string | null | undefined> {
    return (await AgentSessionRepository.findById(pool, testWorkspaceId, sessionId))?.providerFailedRoute
  }

  test("should record the failed model, hand it to the next attempt, and clear it on a non-provider failure", async () => {
    const attempt = sessionAttempts()

    const first = await attempt(0, (_session, report) => {
      report(SONNET)
      throw providerError(true)
    })
    expect(first.outcome).toMatchObject({ status: "failed", willRetry: true, retryable: true })
    expect(first.received?.providerFailedRoute).toBeNull()
    expect(await recordedModel(first.outcome.sessionId!)).toBe(SONNET)

    const second = await attempt(1, (_session, report) => {
      report(HAIKU)
      throw new Error("tool exploded")
    })
    expect(second.received).toMatchObject({ id: first.outcome.sessionId, providerFailedRoute: SONNET })
    expect(second.outcome).toMatchObject({ status: "failed", willRetry: true, retryable: true })
    expect(await recordedModel(first.outcome.sessionId!)).toBeNull()

    const third = await attempt(2, () => {
      throw new Error("again")
    })
    expect(third.received?.providerFailedRoute).toBeNull()
  })

  test("should retry a non-retryable provider failure while each attempt runs a new route, then stop when a route fails again", async () => {
    const attempt = sessionAttempts()

    const first = await attempt(0, (_session, report) => {
      report(SONNET)
      throw providerError(false)
    })
    expect(first.outcome).toMatchObject({ status: "failed", willRetry: true, retryable: true })
    expect(await recordedModel(first.outcome.sessionId!)).toBe(SONNET)

    const second = await attempt(1, (_session, report) => {
      report(HAIKU)
      throw providerError(false)
    })
    expect(second.received?.providerFailedRoute).toBe(SONNET)
    expect(second.outcome).toMatchObject({ status: "failed", willRetry: true, retryable: true })
    expect(await recordedModel(first.outcome.sessionId!)).toBe(HAIKU)

    const third = await attempt(2, (_session, report) => {
      report(HAIKU)
      throw providerError(false)
    })
    expect(third.received?.providerFailedRoute).toBe(HAIKU)
    expect(third.outcome).toMatchObject({ status: "failed", willRetry: false, retryable: false })
  })
})
