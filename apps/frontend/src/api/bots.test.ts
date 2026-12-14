import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { THREA_CLIENT_HEADER, THREA_WEB_CLIENT } from "@threahq/types"
import { botsApi } from "./bots"

const originalFetch = globalThis.fetch

function respond(body: unknown, status = 200) {
  vi.mocked(globalThis.fetch).mockResolvedValueOnce(
    body === null
      ? new Response(null, { status })
      : new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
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

describe("botsApi on the public API", () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn() as unknown as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it("should return the minted key and its one-time value when creating a bot key", async () => {
    const key = { id: "bak_1", botId: "bot_1", name: "ci", keyPrefix: "threa_bk_ab", scopes: ["messages:read"] }
    respond({ data: { key, value: "threa_bk_secret" } }, 201)

    const result = await botsApi.createKey("ws_1", "bot_1", { name: "ci", scopes: ["messages:read"] })

    expect({ result, call: lastCall() }).toEqual({
      result: { key, value: "threa_bk_secret" },
      call: { url: "/api/v1/workspaces/ws_1/bots/bot_1/keys", method: "POST", clientHeader: THREA_WEB_CLIENT },
    })
  })

  it("should return the webhook itself when updating a webhook", async () => {
    const webhook = { id: "hook_1", botId: "bot_1", streamId: "stream_2", name: "alerts" }
    respond({ data: webhook })

    const result = await botsApi.updateWebhook("ws_1", "bot_1", "hook_1", { streamId: "stream_2" })

    expect({ result, call: lastCall() }).toEqual({
      result: webhook,
      call: {
        url: "/api/v1/workspaces/ws_1/bots/bot_1/webhooks/hook_1",
        method: "PATCH",
        clientHeader: THREA_WEB_CLIENT,
      },
    })
  })

  it("should grant with PUT and revoke with DELETE on the bot's stream", async () => {
    respond(null, 204)
    await botsApi.grantStreamAccess("ws_1", "bot_1", "stream_1")
    const granted = lastCall()
    respond(null, 204)
    await botsApi.revokeStreamAccess("ws_1", "bot_1", "stream_1")
    const revoked = lastCall()

    const url = "/api/v1/workspaces/ws_1/bots/bot_1/streams/stream_1"
    expect({ granted, revoked }).toEqual({
      granted: { url, method: "PUT", clientHeader: THREA_WEB_CLIENT },
      revoked: { url, method: "DELETE", clientHeader: THREA_WEB_CLIENT },
    })
  })
})
