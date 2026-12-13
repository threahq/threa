import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CURRENT_API_VERSION, THREA_CLIENT_HEADER, THREA_VERSION_HEADER, THREA_WEB_CLIENT } from "@threahq/types"
import { v1 } from "./v1"

const originalFetch = globalThis.fetch

describe("v1 client", () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn() as unknown as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it("should call the workspace's v1 path with the session and the web-client header, and unwrap data", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { installUrl: "https://example.test/install" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    )

    const result = await v1.post<{ installUrl: string }>("ws_1", "/integrations/github/install-url")

    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[0]!
    expect({
      result,
      url,
      method: init?.method,
      credentials: init?.credentials,
      clientHeader: (init?.headers as Record<string, string>)[THREA_CLIENT_HEADER],
      versionHeader: (init?.headers as Record<string, string>)[THREA_VERSION_HEADER],
    }).toEqual({
      result: { installUrl: "https://example.test/install" },
      url: "/api/v1/workspaces/ws_1/integrations/github/install-url",
      method: "POST",
      credentials: "include",
      clientHeader: THREA_WEB_CLIENT,
      versionHeader: CURRENT_API_VERSION,
    })
  })

  it("should resolve a 204 to undefined", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(null, { status: 204 }))

    await expect(v1.post("ws_1", "/invitations/inv_1/revoke")).resolves.toBeUndefined()
  })
})
