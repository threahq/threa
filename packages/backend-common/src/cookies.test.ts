import { describe, expect, test } from "bun:test"
import type { Response } from "express"
import { MAX_ALT_SLOTS, SessionCookies, sessionCookieConfigFromEnv, type SessionCookieOptions } from "./cookies"

type CookieCall =
  | { type: "clear"; name: string; options: SessionCookieOptions }
  | { type: "set"; name: string; value: string; options: SessionCookieOptions }

function makeResponseRecorder(): { res: Response; calls: CookieCall[] } {
  const calls: CookieCall[] = []
  const res = {
    clearCookie(name: string, options: SessionCookieOptions) {
      calls.push({ type: "clear", name, options })
      return this
    },
    cookie(name: string, value: string, options: SessionCookieOptions) {
      calls.push({ type: "set", name, value, options })
      return this
    },
  } as unknown as Response

  return { res, calls }
}

const NAME = "wos_session_test"
const DOMAIN_OPTIONS = {
  path: "/",
  httpOnly: true,
  secure: true,
  sameSite: "lax" as const,
  maxAge: 123,
  domain: ".threa.io",
}
const cookies = new SessionCookies({ name: NAME, options: DOMAIN_OPTIONS })

describe("session cookies", () => {
  test("setting a domain-scoped session first clears a host-only cookie with the same name", () => {
    const { res, calls } = makeResponseRecorder()

    cookies.set(res, "sealed-session")

    expect(calls).toEqual([
      {
        type: "clear",
        name: NAME,
        options: { path: "/", httpOnly: true, secure: true, sameSite: "lax" },
      },
      { type: "set", name: NAME, value: "sealed-session", options: DOMAIN_OPTIONS },
    ])
  })

  test("two environments in one process never see each other's cookies", () => {
    const secondary = new SessionCookies({ name: "wos_session_secondary", options: DOMAIN_OPTIONS })
    const jar = { [NAME]: "prod-active", wos_session_secondary: "secondary-active" }

    expect(cookies.read(jar)).toBe("prod-active")
    expect(secondary.read(jar)).toBe("secondary-active")
    expect(secondary.altName(0)).toBe("wos_session_secondary_alt_0")
  })
})

describe("alt session cookies", () => {
  test("readAlts returns only this env's occupied slots, sorted, ignoring active and foreign-env cookies", () => {
    const jar: Record<string, string> = {
      [NAME]: "active-sealed",
      [`${NAME}_alt_1`]: "slot1",
      [`${NAME}_alt_0`]: "slot0",
      [`${NAME}_alt_${MAX_ALT_SLOTS}`]: "out-of-range",
      // Parses to slot 1; taking it would return slot 1 twice.
      [`${NAME}_alt_01`]: "non-canonical",
      [`${NAME}_alt_2`]: "",
      wos_session_alt_0: "prod-foreign",
      wos_session_secondary_alt_0: "secondary-foreign",
      unrelated: "noise",
    }

    expect(cookies.readAlts(jar)).toEqual([
      { slot: 0, sealed: "slot0" },
      { slot: 1, sealed: "slot1" },
    ])
  })
})

describe("sessionCookieConfigFromEnv", () => {
  test("an unset name is a boot failure, not a default that could clobber the prod cookie", () => {
    expect(() => sessionCookieConfigFromEnv({})).toThrow("SESSION_COOKIE_NAME is required")
  })
})
