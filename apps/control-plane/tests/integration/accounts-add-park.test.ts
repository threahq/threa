import { describe, expect, test } from "bun:test"
import type { Response } from "express"
import { SessionCookies, type AuthResult, type AuthService } from "@threahq/backend-common"
import { AccountsService } from "../../src/features/accounts"

const SESSION_COOKIE_NAME = "wos_session_test_add_park"
const sessionCookies = new SessionCookies({
  name: SESSION_COOKIE_NAME,
  options: { path: "/", httpOnly: true, secure: false, sameSite: "lax" },
})

describe("AccountsService.addAndParkActive", () => {
  test("should park the rotated sealed when WorkOS refreshes the previous session during an add", async () => {
    const replies: Record<string, AuthResult> = {
      sealed_a_active: {
        success: true,
        refreshed: true,
        sealedSession: "sealed_a_rotated",
        user: {
          id: "user_a",
          email: "a@example.com",
          firstName: "A",
          lastName: null,
          emailVerified: true,
          permissions: null,
        },
      },
    }
    const authService = {
      authenticateSession: async (sealed: string) =>
        replies[sealed] ?? { success: false, refreshed: false, reason: "not_found" },
    } as unknown as AuthService
    const cookies = new Map<string, string | null>()
    const res = {
      cookie(name: string, value: string) {
        cookies.set(name, value)
        return res
      },
      clearCookie(name: string) {
        cookies.set(name, null)
        return res
      },
    } as unknown as Response
    const service = new AccountsService({
      sessionCookies,
      authService,
      membership: { isMember: async () => false },
    })

    const result = await service.addAndParkActive(res, {}, "sealed_a_active", "sealed_b_new", "user_b")

    expect({ result, cookies: Object.fromEntries(cookies) }).toEqual({
      result: { ok: true },
      cookies: { [SESSION_COOKIE_NAME]: "sealed_b_new", [sessionCookies.altName(0)]: "sealed_a_rotated" },
    })
  })
})
