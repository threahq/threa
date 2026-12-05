import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fetchAttachmentBytes } from "./attachments"
import { ThreaApiError, ThreaClient } from "./client"
import { DelegationClient } from "./delegation-client"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => fetchSpy.mockReset())

/** 200 whose body never produces bytes and errors when the request aborts — a stalled server/proxy after headers. */
function stalledResponse(init: RequestInit | undefined): Response {
  const signal = init?.signal as AbortSignal | undefined
  const stalled = new ReadableStream({
    start(controller) {
      signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")))
    },
  })
  return new Response(stalled, { status: 200, headers: { "content-type": "application/json" } })
}

// The 2026-08-10 incident: bodies that stalled after headers hung the channel's
// request forever, the MCP server went unresponsive, and Claude Code
// SIGINT-restarted it, failing in-flight invocations as "channel shut down".
// Every HTTP body read must reject at the timeout instead.
const stalledFetch = (async (_input: string | URL | Request, init?: RequestInit) =>
  stalledResponse(init)) as unknown as typeof fetch

describe("stalled response bodies reject at the fetch timeout", () => {
  it("ThreaClient.request", async () => {
    fetchSpy.mockImplementation(stalledFetch)
    const client = new ThreaClient({
      baseUrl: "https://example.test",
      workspaceId: "ws_1",
      apiKey: "key",
      fetchTimeoutMs: 25,
    })
    await expect(client.getMe()).rejects.toThrow()
  })

  it("DelegationClient.request", async () => {
    fetchSpy.mockImplementation(stalledFetch)
    const client = new DelegationClient({
      baseUrl: "https://example.test",
      workspaceId: "ws_1",
      apiKey: "key",
      fetchTimeoutMs: 25,
    })
    await expect(client.get("dlg_1")).rejects.toThrow()
  })

  it("fetchAttachmentBytes (pre-signed download)", async () => {
    fetchSpy.mockImplementation(stalledFetch)
    await expect(fetchAttachmentBytes("https://storage.example.test/blob", 25)).rejects.toThrow()
  })
})

function jsonFetch(body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch
}

describe("claim retry hints", () => {
  const client = new ThreaClient({ baseUrl: "https://example.test", workspaceId: "ws_1", apiKey: "key" })

  for (const [headers, expected] of [
    [{ "Retry-After": "12" }, 12_000],
    [{ "RateLimit-Reset": "27" }, 27_000],
    [{ "Retry-After": "12", "RateLimit-Reset": "27" }, 12_000],
    [{ "Retry-After": "invalid", "RateLimit-Reset": "27" }, 27_000],
    [{ "RateLimit-Reset": "invalid" }, undefined],
  ] as const) {
    it(`should preserve the retry delay from ${JSON.stringify(headers)}`, async () => {
      fetchSpy.mockImplementation((async () => new Response("", { status: 429, headers })) as unknown as typeof fetch)
      const error = await client.claim({}).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(ThreaApiError)
      expect(error).toMatchObject({ status: 429, retryAfterMs: expected })
    })
  }

  it("should interpret an HTTP-date Retry-After relative to the response time", async () => {
    const now = spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-06T16:48:58Z"))
    try {
      fetchSpy.mockImplementation(
        (async () =>
          new Response("", {
            status: 503,
            headers: { "Retry-After": "Sun, 06 Sep 2026 16:49:38 GMT" },
          })) as unknown as typeof fetch
      )
      const error = await client.claim({}).catch((error: unknown) => error)
      expect(error).toMatchObject({ status: 503, retryAfterMs: 40_000 })
    } finally {
      now.mockRestore()
    }
  })
})

describe("ThreaClient.sendMessage", () => {
  const client = new ThreaClient({ baseUrl: "https://example.test", workspaceId: "ws_1", apiKey: "key" })

  it("returns the sent message's id", async () => {
    fetchSpy.mockImplementation(jsonFetch({ data: { id: "msg_1", streamId: "stream_1" }, slots: {} }))
    expect(await client.sendMessage("stream_1", { content: "hi" })).toEqual({ id: "msg_1" })
  })

  it("throws when the response carries no usable message id", async () => {
    // The response is parsed, never validated, so a truthy non-string would be
    // returned as an id and reach harnessd as a `--anchor` argument.
    for (const id of [undefined, "", 123, { id: "msg_1" }]) {
      fetchSpy.mockImplementation(jsonFetch({ data: { id }, slots: {} }))
      await expect(client.sendMessage("stream_1", { content: "hi" })).rejects.toThrow(/no message id/)
    }
  })
})

describe("ThreaClient.briefSession", () => {
  const client = new ThreaClient({ baseUrl: "https://example.test", workspaceId: "ws_1", apiKey: "key" })

  it("posts the brief and returns the invocation and the stream it answers in", async () => {
    let sent: { url: string; body: unknown } | undefined
    fetchSpy.mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      sent = { url: String(input), body: JSON.parse(String(init?.body)) }
      return new Response(JSON.stringify({ data: { invocationId: "binv_1", streamId: "stream_thread" } }), {
        status: 201,
        headers: { "content-type": "application/json" },
      })
    }) as unknown as typeof fetch)
    const body = {
      instanceId: "inst_1",
      runtimeSessionId: "sess_1",
      content: "Fix the flaky test",
      thread: { anchorId: "msg_spawn", displayName: "helper" },
    }

    expect({ briefed: await client.briefSession(body), sent }).toEqual({
      briefed: { invocationId: "binv_1", streamId: "stream_thread" },
      sent: { url: "https://example.test/api/v1/workspaces/ws_1/bot-runtime/sessions/brief", body },
    })
  })
})

it("should post runtime adoption identity and preserve terminal response", async () => {
  fetchSpy.mockImplementation(jsonFetch({ data: { status: "completed", invocationId: "binv_old" } }))
  const client = new ThreaClient({ baseUrl: "https://example.test", workspaceId: "ws_1", apiKey: "key" })
  const body = {
    instanceId: "instance",
    runtimeSessionId: "session",
    responseStreamId: "stream",
    externalRunId: "run",
    attachmentRequestId: "request",
    claimTtlSeconds: 120,
  }
  expect(await client.adoptRuntimeRun(body)).toEqual({ status: "completed", invocationId: "binv_old" })
  const [url, init] = fetchSpy.mock.calls[0]!
  expect({ url, method: init?.method, body: JSON.parse(init?.body as string) }).toEqual({
    url: "https://example.test/api/v1/workspaces/ws_1/bot-invocations/adopt",
    method: "POST",
    body,
  })
})

describe("setReaction", () => {
  const client = new ThreaClient({ baseUrl: "https://example.test", workspaceId: "ws_1", apiKey: "key" })

  for (const [present, method] of [
    [true, "PUT"],
    [false, "DELETE"],
  ] as const) {
    it(`${method} the url-encoded emoji route and tolerates 204`, async () => {
      const seen: Array<{ url: string; method?: string }> = []
      fetchSpy.mockImplementation((async (url: string, init?: RequestInit) => {
        seen.push({ url, method: init?.method })
        return new Response(null, { status: 204 })
      }) as unknown as typeof fetch)
      await client.setReaction("msg_1", "👍", present)
      expect(seen).toEqual([
        { url: "https://example.test/api/v1/workspaces/ws_1/messages/msg_1/reactions/%F0%9F%91%8D", method },
      ])
    })
  }

  it("uploads a large file in parts through the workspace's upload routes with its key", async () => {
    const dir = mkdtempSync(join(tmpdir(), "client-large-"))
    const path = join(dir, "big.bin")
    writeFileSync(path, "abcd")
    const seen: Array<{ url: string; auth: string | null }> = []
    fetchSpy.mockImplementation((async (url: string, init?: RequestInit) => {
      seen.push({ url, auth: new Headers(init?.headers).get("authorization") })
      const attachment = { id: "attach_1", filename: "big.bin", mimeType: "application/octet-stream", sizeBytes: 4 }
      if (url.endsWith("/attachments/uploads")) {
        return Response.json({ data: { attachment, partSizeBytes: 4, partCount: 1 } }, { status: 201 })
      }
      if (url.endsWith("/parts")) {
        return Response.json({
          data: {
            parts: [{ partNumber: 1, url: "https://storage.test/1", sizeBytes: 4 }],
            uploaded: [],
            expiresIn: 60,
          },
        })
      }
      if (url.endsWith("/complete")) return Response.json({ data: attachment }, { status: 201 })
      return new Response(null, { status: 200 })
    }) as unknown as typeof fetch)
    try {
      const uploaded = await client.uploadLargeAttachment({
        path,
        filename: "big.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 4,
      })
      expect({ id: uploaded.id, seen }).toEqual({
        id: "attach_1",
        seen: [
          { url: "https://example.test/api/v1/workspaces/ws_1/attachments/uploads", auth: "Bearer key" },
          { url: "https://example.test/api/v1/workspaces/ws_1/attachments/attach_1/parts", auth: "Bearer key" },
          { url: "https://storage.test/1", auth: null },
          { url: "https://example.test/api/v1/workspaces/ws_1/attachments/attach_1/complete", auth: "Bearer key" },
        ],
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("surfaces API errors as ThreaApiError", async () => {
    fetchSpy.mockImplementation((async () => new Response("nope", { status: 404 })) as unknown as typeof fetch)
    await expect(client.setReaction("msg_x", ":tada:", true)).rejects.toBeInstanceOf(ThreaApiError)
  })
})
