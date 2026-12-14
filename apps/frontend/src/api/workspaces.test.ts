import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { THREA_CLIENT_HEADER, THREA_WEB_CLIENT } from "@threahq/types"
import { workspacesApi } from "./workspaces"

const originalFetch = globalThis.fetch

const key = {
  id: "uak_1",
  name: "laptop",
  keyPrefix: "threa_uk_ab",
  scopes: ["messages:read"],
  apiVersion: null,
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
}

function respond(body: unknown, status = 200) {
  vi.mocked(globalThis.fetch).mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
  )
}

function lastCall() {
  const [url, init] = vi.mocked(globalThis.fetch).mock.calls.at(-1)!
  return {
    url,
    method: init?.method,
    clientHeader: (init?.headers as Record<string, string>)[THREA_CLIENT_HEADER],
  }
}

describe("workspacesApi personal API keys on the public API", () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn() as unknown as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it("should list the caller's keys from the me/api-keys collection", async () => {
    respond({ data: [key] })

    const result = await workspacesApi.listUserApiKeys("ws_1")

    expect({ result, call: lastCall() }).toEqual({
      result: [key],
      call: { url: "/api/v1/workspaces/ws_1/me/api-keys", method: "GET", clientHeader: THREA_WEB_CLIENT },
    })
  })

  it("should return the minted key and its one-time value when creating a key", async () => {
    respond({ data: { key, value: "threa_uk_secret" } }, 201)

    const result = await workspacesApi.createUserApiKey("ws_1", { name: "laptop", scopes: ["messages:read"] })

    expect(result).toEqual({ key, value: "threa_uk_secret" })
  })

  it("should return the updated key when pinning a version", async () => {
    respond({ data: { ...key, apiVersion: "2026-12-06" } })

    const result = await workspacesApi.updateUserApiKeyVersion("ws_1", "uak_1", "2026-12-06")

    expect({ result, call: lastCall() }).toEqual({
      result: { ...key, apiVersion: "2026-12-06" },
      call: { url: "/api/v1/workspaces/ws_1/me/api-keys/uak_1", method: "PATCH", clientHeader: THREA_WEB_CLIENT },
    })
  })
})
