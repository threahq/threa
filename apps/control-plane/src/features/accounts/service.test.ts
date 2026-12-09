import { describe, expect, test } from "bun:test"
import type { Response } from "express"
import { SessionCookies, type AuthResult, type AuthService } from "@threahq/backend-common"
import { AccountsService } from "./service"

const SESSION_COOKIE_NAME = "wos_session_test_accounts"
const sessionCookies = new SessionCookies({
  name: SESSION_COOKIE_NAME,
  options: { path: "/", httpOnly: true, secure: false, sameSite: "lax" },
})
const altCookieName = (slot: number) => sessionCookies.altName(slot)

interface RecordingResponse extends Response {
  __cookies: Map<string, string | null>
}

function makeRes(): RecordingResponse {
  const cookies = new Map<string, string | null>()
  const res = {
    __cookies: cookies,
    cookie(name: string, value: string) {
      cookies.set(name, value)
      return this
    },
    clearCookie(name: string) {
      cookies.set(name, null)
      return this
    },
  }
  return res as unknown as RecordingResponse
}

type AuthReply = AuthResult | ((sealed: string) => AuthResult)

class ProgrammableAuthService implements AuthService {
  private replies = new Map<string, AuthReply>()
  readonly revoked: string[] = []

  on(sealed: string, reply: AuthReply): void {
    this.replies.set(sealed, reply)
  }

  async authenticateSession(sealed: string): Promise<AuthResult> {
    const reply = this.replies.get(sealed)
    if (!reply) return { success: false, refreshed: false, reason: "not_found" }
    return typeof reply === "function" ? reply(sealed) : reply
  }

  async authenticateWithCode(): Promise<AuthResult> {
    return { success: false, refreshed: false, reason: "unused" }
  }
  getAuthorizationUrl(): string {
    return "/unused"
  }
  async sendMagicAuthCode(): Promise<{ ok: true } | { ok: false; reason: string }> {
    return { ok: true }
  }
  async authenticateWithMagicAuth(): Promise<AuthResult> {
    return { success: false, refreshed: false, reason: "unused" }
  }
  async getLogoutUrl(): Promise<string | null> {
    return null
  }
  async revokeSession(sealed: string): Promise<boolean> {
    this.revoked.push(sealed)
    return true
  }
}

const NEVER_MEMBER = {
  async isMember(): Promise<boolean> {
    return false
  },
}

function makeUser(id: string): NonNullable<AuthResult["user"]> {
  return { id, email: `${id}@example.com`, firstName: id, lastName: null, emailVerified: true, permissions: null }
}

describe("AccountsService — refreshed sealed propagation", () => {
  test("switch uses the rotated sealed when WorkOS refreshes the parked session", async () => {
    const auth = new ProgrammableAuthService()
    auth.on("sealed_b_active", { success: true, refreshed: false, user: makeUser("user_b") })
    auth.on("sealed_a_stale", {
      success: true,
      refreshed: true,
      sealedSession: "sealed_a_rotated",
      user: makeUser("user_a"),
    })
    auth.on("sealed_a_rotated", { success: true, refreshed: false, user: makeUser("user_a") })

    const service = new AccountsService({ sessionCookies, authService: auth, membership: NEVER_MEMBER })
    const res = makeRes()
    const cookies = { [altCookieName(0)]: "sealed_a_stale" }

    const result = await service.switch(res, cookies, "sealed_b_active", makeUser("user_b"), "user_a")

    expect(result).toEqual({ activeUserId: "user_a" })
    expect(res.__cookies.get(SESSION_COOKIE_NAME)).toBe("sealed_a_rotated")
    expect(res.__cookies.get(altCookieName(0))).toBe("sealed_b_active")
  })

  test("removeCurrentAndPromote revokes the rotated sealed and promotes the alt", async () => {
    const auth = new ProgrammableAuthService()
    auth.on("sealed_a_active", {
      success: true,
      refreshed: true,
      sealedSession: "sealed_a_rotated",
      user: makeUser("user_a"),
    })
    auth.on("sealed_b_parked", { success: true, refreshed: false, user: makeUser("user_b") })

    const service = new AccountsService({ sessionCookies, authService: auth, membership: NEVER_MEMBER })
    const res = makeRes()
    const cookies = { [altCookieName(0)]: "sealed_b_parked" }

    const promoted = await service.removeCurrentAndPromote(res, cookies, "sealed_a_active")

    expect(promoted).toBe(true)
    expect(res.__cookies.get(SESSION_COOKIE_NAME)).toBe("sealed_b_parked")
    expect(res.__cookies.get(altCookieName(0))).toBeNull()
    expect(auth.revoked).toEqual(["sealed_a_rotated"])
  })

  test("removeCurrentAndPromote returns false when the only parked alt is stale", async () => {
    const auth = new ProgrammableAuthService()
    auth.on("sealed_a_active", { success: true, refreshed: false, user: makeUser("user_a") })

    const service = new AccountsService({ sessionCookies, authService: auth, membership: NEVER_MEMBER })
    const res = makeRes()
    const cookies = { [altCookieName(0)]: "stale_alt" }

    const promoted = await service.removeCurrentAndPromote(res, cookies, "sealed_a_active")

    expect(promoted).toBe(false)
    expect(res.__cookies.size).toBe(0)
    expect(auth.revoked).toEqual([])
  })
})
