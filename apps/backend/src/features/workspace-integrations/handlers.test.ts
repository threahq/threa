import { describe, expect, test } from "bun:test"
import { buildProviderCallbackRedirectUrl } from "./handlers"

describe("buildProviderCallbackRedirectUrl", () => {
  const allowedOrigins = ["http://localhost:3000", "https://app.threa.io"]

  test("returns an absolute frontend URL when the forwarded origin is allowlisted", () => {
    const url = buildProviderCallbackRedirectUrl(
      {
        headers: {
          "x-forwarded-host": "localhost:3000",
          "x-forwarded-proto": "http",
        },
        protocol: "http",
      } as any,
      "ws_123",
      allowedOrigins
    )

    expect(url).toBe("http://localhost:3000/w/ws_123?settings=integrations")
  })

  test("falls back to a relative path when the forwarded origin is not in the allowlist", () => {
    const url = buildProviderCallbackRedirectUrl(
      {
        headers: {
          "x-forwarded-host": "evil.example",
          "x-forwarded-proto": "https",
        },
        protocol: "https",
      } as any,
      "ws_123",
      allowedOrigins
    )

    expect(url).toBe("/w/ws_123?settings=integrations")
  })

  test("falls back to a relative path when the forwarded host is malformed", () => {
    const url = buildProviderCallbackRedirectUrl(
      {
        headers: {
          "x-forwarded-host": "not a valid host",
          "x-forwarded-proto": "https",
        },
        protocol: "https",
      } as any,
      "ws_123",
      allowedOrigins
    )

    expect(url).toBe("/w/ws_123?settings=integrations")
  })
})
