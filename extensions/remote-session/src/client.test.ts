import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fetchAttachmentBytes } from "./attachments"
import { ThreaApiError, ThreaClient } from "./client"
import { DelegationClient } from "./delegation-client"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => fetchSpy.mockReset())

function stalledResponse(init: RequestInit | undefined): Response {
  const signal = init?.signal as AbortSignal | undefined
  const stalled = new ReadableStream({
    start(controller) {
      signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")))
    },
  })
  return new Response(stalled, { status: 200, headers: { "content-type": "application/json" } })
}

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

  it("should reject a delegation request when its body stalls past the fetch timeout", async () => {
    fetchSpy.mockImplementation(stalledFetch)
    const client = new DelegationClient({
      baseUrl: "https://example.test",
      workspaceId: "ws_1",
      apiKey: "key",
      fetchTimeoutMs: 25,
    })
    expect(await settleWithin(client.get("dlg_1"))).toBe("rejected")
  })

  it("should reject an attachment download when its body stalls past the timeout", async () => {
    fetchSpy.mockImplementation(stalledFetch)
    expect(await settleWithin(fetchAttachmentBytes("https://storage.test/x", 25))).toBe("rejected")
  })
})

function settleWithin(promise: Promise<unknown>): Promise<string> {
  return Promise.race([
    promise.then(
      () => "resolved",
      () => "rejected"
    ),
    Bun.sleep(1_000).then(() => "still stalled"),
  ])
}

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
})

describe("ThreaClient.sendMessage", () => {
  const client = new ThreaClient({ baseUrl: "https://example.test", workspaceId: "ws_1", apiKey: "key" })

  it("returns the sent message's id", async () => {
    fetchSpy.mockImplementation(jsonFetch({ data: { id: "msg_1", streamId: "stream_1" }, slots: {} }))
    expect(await client.sendMessage("stream_1", { content: "hi" })).toEqual({ id: "msg_1" })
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

describe("session starter calls", () => {
  const client = new ThreaClient({ baseUrl: "https://example.test", workspaceId: "ws_1", apiKey: "key" })
  const STARTABLE = {
    rootStreamId: "stream_pad",
    instanceId: "brti_minted",
    runtimeSessionId: "brts_minted",
    runtimeKind: "t3code",
    displayName: null,
  }

  it("should list the sessions Threa linked for a starter", async () => {
    fetchSpy.mockImplementation(jsonFetch({ data: [STARTABLE] }))

    const listed = await client.listStartableSessions("t3-host starter")

    expect({ listed, url: fetchSpy.mock.calls[0]![0] }).toEqual({
      listed: [STARTABLE],
      url: "https://example.test/api/v1/workspaces/ws_1/bot-runtime/sessions/startable?starterInstanceId=t3-host+starter",
    })
  })

  it("should report a failed start and surface a session that already started as a 409", async () => {
    fetchSpy.mockImplementation((async () =>
      Response.json({ code: "RUNTIME_SESSION_STARTED", error: "started" }, { status: 409 })) as unknown as typeof fetch)
    const body = { instanceId: "brti_minted", runtimeSessionId: "brts_minted", message: "did not come up" }

    const error = await client.reportSessionStartFailed(body).catch((caught: unknown) => caught)

    const [url, init] = fetchSpy.mock.calls[0]!
    expect({ error, url, method: init?.method, body: JSON.parse(init?.body as string) }).toEqual({
      error: expect.objectContaining({ status: 409, code: "RUNTIME_SESSION_STARTED" }),
      url: "https://example.test/api/v1/workspaces/ws_1/bot-runtime/sessions/start-failed",
      method: "POST",
      body,
    })
  })
})

describe("setReaction", () => {
  const client = new ThreaClient({ baseUrl: "https://example.test", workspaceId: "ws_1", apiKey: "key" })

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
