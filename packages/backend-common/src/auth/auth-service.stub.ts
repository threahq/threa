import type { SocialProvider } from "@threahq/types"
import type { AuthResult, AuthService } from "./auth-service"

export interface DevLoginResult {
  user: { id: string; email: string; name: string; emailVerified: boolean }
  session: string
}

export class StubAuthService implements AuthService {
  private users: Map<string, { id: string; email: string; firstName: string | null; lastName: string | null }> =
    new Map()
  private revoked = new Set<string>()
  private magicCodes = new Map<string, string>()
  magicCodeForTests = "123456"

  async devLogin(options: { email?: string; name?: string } = {}): Promise<DevLoginResult> {
    const email = options.email || "test@example.com"
    const name = options.name || "Test User"

    const fakeWorkosUserId = `workos_test_${Buffer.from(email).toString("base64url")}`

    const session = this.registerTestUser({
      id: fakeWorkosUserId,
      email,
      firstName: name,
    })

    return {
      user: { id: fakeWorkosUserId, email, name, emailVerified: true },
      session,
    }
  }

  registerTestUser(user: { id: string; email: string; firstName?: string | null; lastName?: string | null }): string {
    this.users.set(user.id, {
      id: user.id,
      email: user.email,
      firstName: user.firstName ?? null,
      lastName: user.lastName ?? null,
    })
    return `test_session_${user.id}`
  }

  clearUsers(): void {
    this.users.clear()
    this.revoked.clear()
    this.magicCodes.clear()
  }

  async revokeSession(sealedSession: string): Promise<boolean> {
    if (!/^test_session_(.+)$/.test(sealedSession)) return false
    this.revoked.add(sealedSession)
    return true
  }

  async authenticateSession(sealedSession: string): Promise<AuthResult> {
    if (!sealedSession) {
      return {
        success: false,
        refreshed: false,
        reason: "no_session_cookie_provided",
        terminal: true,
      }
    }

    const match = sealedSession.match(/^test_session_(.+)$/)
    if (!match) {
      return { success: false, refreshed: false, reason: "invalid_session_format", terminal: true }
    }

    if (this.revoked.has(sealedSession)) {
      return { success: false, refreshed: false, reason: "session_revoked", terminal: true }
    }

    const userId = match[1]
    let user = this.users.get(userId)

    if (!user && userId?.startsWith("workos_test_")) {
      const emailPart = userId.slice("workos_test_".length)
      const email = Buffer.from(emailPart, "base64url").toString()
      user = { id: userId, email, firstName: null, lastName: null }
      this.users.set(userId, user)
    }

    if (!user) {
      return { success: false, refreshed: false, reason: "user_not_found" }
    }

    return {
      success: true,
      user: { ...user, emailVerified: true, permissions: null },
      refreshed: false,
    }
  }

  async authenticateWithCode(code: string): Promise<AuthResult> {
    const match = code.match(/^test_code_(.+)$/)
    if (!match) {
      return { success: false, refreshed: false, reason: "invalid_code" }
    }

    const userId = match[1]
    const user = this.users.get(userId)

    if (!user) {
      return { success: false, refreshed: false, reason: "user_not_found" }
    }

    return {
      success: true,
      user: { ...user, emailVerified: true, permissions: null },
      sealedSession: `test_session_${userId}`,
      refreshed: false,
    }
  }

  getAuthorizationUrl(redirectTo?: string, redirectUri?: string, options?: { provider?: SocialProvider }): string {
    const state = redirectTo ? Buffer.from(redirectTo).toString("base64") : ""
    const params = new URLSearchParams({ state })
    if (redirectUri) {
      params.set("redirect_uri", redirectUri)
    }
    if (options?.provider) {
      params.set("provider", options.provider)
    }
    return `/test-auth-login?${params.toString()}`
  }

  async sendMagicAuthCode(email: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (!email) return { ok: false, reason: "send_failed" }
    this.magicCodes.set(email.toLowerCase(), this.magicCodeForTests)
    return { ok: true }
  }

  async authenticateWithMagicAuth(email: string, code: string): Promise<AuthResult> {
    const normalized = email.toLowerCase()
    const expected = this.magicCodes.get(normalized)
    if (!expected || expected !== code) {
      return { success: false, refreshed: false, reason: "authentication_failed" }
    }
    this.magicCodes.delete(normalized)

    const fakeWorkosUserId = `workos_test_${Buffer.from(normalized).toString("base64url")}`
    const existing = this.users.get(fakeWorkosUserId)
    const user = existing ?? {
      id: fakeWorkosUserId,
      email: normalized,
      firstName: normalized.split("@")[0] ?? null,
      lastName: null,
    }
    this.users.set(fakeWorkosUserId, user)

    return {
      success: true,
      user: { ...user, emailVerified: true, permissions: null },
      sealedSession: `test_session_${fakeWorkosUserId}`,
      refreshed: false,
    }
  }

  async getLogoutUrl(_sealedSession: string, returnTo?: string): Promise<string | null> {
    if (returnTo) {
      const params = new URLSearchParams({ return_to: returnTo })
      return `/test-logged-out?${params.toString()}`
    }
    return "/test-logged-out"
  }
}
