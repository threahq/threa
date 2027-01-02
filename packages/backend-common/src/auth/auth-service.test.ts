import { describe, expect, test } from "bun:test"
import { WorkosAuthService } from "./auth-service"

const CONFIG = {
  apiKey: "sk_test",
  clientId: "client_test",
  redirectUri: "https://app.test/callback",
  cookiePassword: "x".repeat(32),
}

interface FakeSession {
  authenticate: () => Promise<unknown>
  refresh: () => Promise<unknown>
}

function makeService(session: FakeSession): { service: WorkosAuthService; refreshCalls: () => number } {
  const service = new WorkosAuthService(CONFIG)
  let refreshCalls = 0
  const wrapped: FakeSession = {
    authenticate: session.authenticate,
    refresh: () => {
      refreshCalls++
      return session.refresh()
    },
  }
  ;(service as any).workos = { userManagement: { loadSealedSession: () => wrapped } }
  return { service, refreshCalls: () => refreshCalls }
}

describe("WorkosAuthService.authenticateSession failure classification", () => {
  test("invalid_grant refresh rejection is NOT terminal (concurrent rotation race must not clear the cookie)", async () => {
    const { service } = makeService({
      authenticate: async () => ({ authenticated: false, reason: "invalid_jwt" }),
      refresh: async () => ({ authenticated: false, reason: "invalid_grant", retryable: false }),
    })

    const result = await service.authenticateSession("sealed")

    expect(result).toMatchObject({ success: false, reason: "invalid_grant", terminal: false })
  })

  test("a refresh that throws (WorkOS unreachable) is NOT terminal — an outage must not force logouts", async () => {
    const { service } = makeService({
      authenticate: async () => ({ authenticated: false, reason: "invalid_jwt" }),
      refresh: async () => {
        throw new Error("Request timeout")
      },
    })

    const result = await service.authenticateSession("sealed")

    expect(result).toMatchObject({ success: false, terminal: false })
  })

  test("a refresh WorkOS could not answer is NOT terminal — an outage must not force logouts", async () => {
    for (const reason of ["server_error", "network_error", "timeout", "rate_limit_exceeded"]) {
      const { service } = makeService({
        authenticate: async () => ({ authenticated: false, reason: "invalid_jwt" }),
        refresh: async () => ({ authenticated: false, reason, retryable: true }),
      })
      expect(await service.authenticateSession("sealed")).toMatchObject({ success: false, reason, terminal: false })
    }
  })

  test("a token that cannot be checked because the signing keys are unreachable is refreshed", async () => {
    const user = { id: "user_1", email: "a@example.com", firstName: null, lastName: null, emailVerified: true }
    const { service } = makeService({
      authenticate: async () => {
        throw new TypeError("fetch failed")
      },
      refresh: async () => ({ authenticated: true, sealedSession: "resealed", user }),
    })

    expect(await service.authenticateSession("sealed")).toMatchObject({
      success: true,
      refreshed: true,
      sealedSession: "resealed",
    })
  })

  test("mfa_enrollment / sso_required refresh rejections are terminal (fresh login flow required)", async () => {
    for (const reason of ["mfa_enrollment", "sso_required"]) {
      const { service } = makeService({
        authenticate: async () => ({ authenticated: false, reason: "invalid_jwt" }),
        refresh: async () => ({ authenticated: false, reason, retryable: false }),
      })
      expect(await service.authenticateSession("sealed")).toMatchObject({ success: false, reason, terminal: true })
    }
  })

  test("an unsealable cookie is terminal and never reaches refresh (which would throw on the same unseal)", async () => {
    const { service, refreshCalls } = makeService({
      authenticate: async () => ({ authenticated: false, reason: "invalid_session_cookie" }),
      refresh: async () => {
        throw new Error("unseal failed")
      },
    })

    const result = await service.authenticateSession("sealed")

    expect(result).toMatchObject({ success: false, reason: "invalid_session_cookie", terminal: true })
    expect(refreshCalls()).toBe(0)
  })
})
