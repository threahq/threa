import { describe, test, expect } from "bun:test"
import { ORIGINAL_HOST_HEADER } from "@threahq/types"
import { TestClient, loginAs } from "../client"

describe("Auth", () => {
  test("GET /api/auth/me returns 401 without session", async () => {
    const client = new TestClient()
    const res = await client.get("/api/auth/me")
    expect(res.status).toBe(401)
  })

  test("POST /api/dev/login sets session cookie and returns user", async () => {
    const client = new TestClient()
    const user = await loginAs(client, "auth-test@example.com", "Auth Tester")

    expect(user.id).toBeTruthy()
    expect(user.email).toBe("auth-test@example.com")
  })

  test("GET /api/auth/logout clears session", async () => {
    const client = new TestClient()
    await loginAs(client, "logout-test@example.com", "Logout Tester")

    // Verify logged in
    const meRes = await client.get("/api/auth/me")
    expect(meRes.status).toBe(200)

    // Logout (returns redirect)
    const logoutRes = await client.get("/api/auth/logout")
    expect(logoutRes.status).toBe(302)

    // Session should be cleared — me should fail
    const afterRes = await client.get("/api/auth/me")
    expect(afterRes.status).toBe(401)
  })

  describe("per-host redirect URI override", () => {
    test("GET /api/auth/login uses dedicated redirect URI when forwarded host matches", async () => {
      const client = new TestClient()
      const res = await client.request("GET", "/api/auth/login?redirect_to=%2F", undefined, {
        "X-Forwarded-Host": "admin.threa.io",
      })
      expect(res.status).toBe(302)
      const location = res.headers.get("location")
      expect(location).toBeTruthy()

      // Stub builds `/test-auth-login?state=<b64>&redirect_uri=<uri>`.
      // We only need a URL-lax parse for the query string.
      const url = new URL(location!, "http://localhost")
      expect(url.pathname).toBe("/test-auth-login")
      expect(url.searchParams.get("redirect_uri")).toBe("https://admin.threa.io/api/auth/callback")

      const state = url.searchParams.get("state")
      expect(state).toBeTruthy()
      const decoded = Buffer.from(state!, "base64").toString("utf-8")
      expect(decoded).toBe("admin.threa.io|/")
    })

    test("should use the router original-host header over X-Forwarded-Host when both are set", async () => {
      const client = new TestClient()
      const res = await client.request("GET", "/api/auth/login?redirect_to=%2F", undefined, {
        [ORIGINAL_HOST_HEADER]: "admin.threa.io",
        "X-Forwarded-Host": "control-plane.up.railway.app",
      })

      const url = new URL(res.headers.get("location")!, "http://localhost")
      expect({ status: res.status, redirectUri: url.searchParams.get("redirect_uri") }).toEqual({
        status: 302,
        redirectUri: "https://admin.threa.io/api/auth/callback",
      })
    })

    test("GET /api/auth/login does NOT override redirect URI for unrelated forwarded hosts", async () => {
      const client = new TestClient()
      const res = await client.request("GET", "/api/auth/login", undefined, {
        "X-Forwarded-Host": "unrelated.example.com",
      })
      expect(res.status).toBe(302)
      const location = res.headers.get("location")
      const url = new URL(location!, "http://localhost")
      expect(url.searchParams.get("redirect_uri")).toBeNull()
    })
  })
})
