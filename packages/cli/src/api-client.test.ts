import { afterEach, expect, spyOn, test } from "bun:test"

import { ThreaApiClient, ThreaApiError } from "./api-client"
import { jsonResponse } from "./test-support"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => {
  fetchSpy.mockReset()
})

function makeClient(sleep: (ms: number) => Promise<void> = async () => {}): ThreaApiClient {
  return new ThreaApiClient({
    baseUrl: "https://app.threa.io/",
    workspaceId: "ws_1",
    apiKey: "threa_uk_secret",
    sleep,
  })
}

test("get builds the workspace path with a bearer header and parses the data envelope", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, { data: { kind: "user" } }))
  const client = makeClient()

  const result = await client.get<{ data: { kind: string } }>("/me")

  expect(result.data.kind).toBe("user")
  const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
  expect(url).toBe("https://app.threa.io/api/v1/workspaces/ws_1/me")
  expect((init.headers as Record<string, string>).Authorization).toBe("Bearer threa_uk_secret")
  expect(init.method).toBe("GET")
})

test("error body maps into ThreaApiError status/code/message", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(400, { error: "bad input", code: "VALIDATION_ERROR" }))
  const client = makeClient()

  const error = (await client.get("/streams").catch((e) => e)) as ThreaApiError
  expect(error).toBeInstanceOf(ThreaApiError)
  expect(error).toMatchObject({ status: 400, code: "VALIDATION_ERROR", message: "bad input" })
})

test("404 carries the missing-scope hint", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(404, { error: "no stream", code: "NOT_FOUND" }))
  const client = makeClient()

  const error = (await client.get("/streams/stream_x").catch((e) => e)) as ThreaApiError
  expect(error.status).toBe(404)
  expect(error.hint).toMatch(/scope/i)
})

test("429 retries with exponential backoff then succeeds", async () => {
  const delays: number[] = []
  fetchSpy
    .mockResolvedValueOnce(jsonResponse(429, { error: "slow down", code: "RATE_LIMITED" }))
    .mockResolvedValueOnce(jsonResponse(429, { error: "slow down", code: "RATE_LIMITED" }))
    .mockResolvedValueOnce(jsonResponse(200, { data: { ok: true } }))
  const client = makeClient(async (ms) => {
    delays.push(ms)
  })

  const result = await client.get<{ data: { ok: boolean } }>("/me")

  expect(result.data.ok).toBe(true)
  expect(delays).toEqual([2_000, 4_000])
})

test("429 gives up after three retries and throws with a rate-limit hint", async () => {
  const delays: number[] = []
  fetchSpy.mockResolvedValue(jsonResponse(429, { error: "slow down", code: "RATE_LIMITED" }))
  const client = makeClient(async (ms) => {
    delays.push(ms)
  })

  const error = (await client.get("/me").catch((e) => e)) as ThreaApiError
  expect(error).toBeInstanceOf(ThreaApiError)
  expect(error.status).toBe(429)
  expect(error.hint).toMatch(/rate limited/i)
  expect(delays).toEqual([2_000, 4_000, 8_000])
})

test("should send one Idempotency-Key per write and reuse it on a 429 retry", async () => {
  fetchSpy
    .mockResolvedValueOnce(jsonResponse(429, { error: "slow down", code: "RATE_LIMITED" }))
    .mockResolvedValueOnce(jsonResponse(201, { data: { ok: true } }))
    .mockResolvedValueOnce(jsonResponse(201, { data: { ok: true } }))
    .mockResolvedValueOnce(jsonResponse(200, { data: { ok: true } }))
  const client = makeClient()

  await client.post("/labels", { name: "a" })
  await client.post("/labels", { name: "b" })
  await client.get("/labels")

  const keys = fetchSpy.mock.calls.map(
    (call) => ((call[1] as RequestInit).headers as Record<string, string>)["Idempotency-Key"]
  )
  expect({
    retryReused: keys[0] === keys[1],
    nextCallFresh: keys[2] !== keys[0],
    getHasKey: keys[3] !== undefined,
  }).toEqual({ retryReused: true, nextCallFresh: true, getHasKey: false })
  expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/)
})

test("should wait the Retry-After seconds on 429 instead of the fixed backoff", async () => {
  const delays: number[] = []
  fetchSpy
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "slow down", code: "RATE_LIMITED" }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "7" },
      })
    )
    .mockResolvedValueOnce(jsonResponse(200, { data: { ok: true } }))
  const client = makeClient(async (ms) => {
    delays.push(ms)
  })

  await client.get("/me")

  expect(delays).toEqual([7_000])
})

test("should fail at once with the Retry-After in the hint when the wait is longer than a minute", async () => {
  fetchSpy.mockResolvedValue(
    new Response(JSON.stringify({ error: "slow down", code: "RATE_LIMITED" }), {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "120" },
    })
  )
  const delays: number[] = []
  const client = makeClient(async (ms) => {
    delays.push(ms)
  })

  const error = (await client.get("/me").catch((e) => e)) as ThreaApiError
  expect({ delays, hint: error.hint, details: error.details }).toEqual({
    delays: [],
    hint: "Rate limited; retry after 120s.",
    details: { retryAfterSeconds: 120 },
  })
})

test("should name the required scopes when a 403 says INSUFFICIENT_SCOPE", async () => {
  fetchSpy.mockResolvedValue(
    jsonResponse(403, {
      error: "Missing required permission: members:write",
      code: "INSUFFICIENT_SCOPE",
      details: { requiredScopes: ["members:write"] },
    })
  )

  const error = (await makeClient()
    .get("/invitations")
    .catch((e) => e)) as ThreaApiError
  expect({ code: error.code, message: error.message, details: error.details }).toEqual({
    code: "INSUFFICIENT_SCOPE",
    message: "Missing required permission: members:write (this operation needs scopes: members:write)",
    details: { requiredScopes: ["members:write"] },
  })
  expect(error.hint).toContain("details.requiredScopes")
})

test("a hung request aborts at the timeout and maps to a TIMEOUT ThreaApiError", async () => {
  const hangUntilAbort = ((_url: unknown, init?: RequestInit) =>
    new Promise((_, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(Object.assign(new Error("The operation was aborted."), { name: "AbortError" }))
      )
    })) as unknown as typeof fetch
  fetchSpy.mockImplementation(hangUntilAbort)
  const client = new ThreaApiClient({
    baseUrl: "https://app.threa.io",
    workspaceId: "ws_1",
    apiKey: "threa_uk_secret",
    timeoutMs: 20,
  })

  const error = (await client.get("/me").catch((e) => e)) as ThreaApiError
  expect(error).toBeInstanceOf(ThreaApiError)
  expect(error.code).toBe("TIMEOUT")
  expect(error.message).toContain("timed out after 20ms")
})

test("should time out when the response body stalls after headers arrive", async () => {
  const headersThenStalledBody = ((_url: unknown, init?: RequestInit) =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          start(controller) {
            init?.signal?.addEventListener("abort", () =>
              controller.error(Object.assign(new Error("The operation was aborted."), { name: "AbortError" }))
            )
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    )) as unknown as typeof fetch
  fetchSpy.mockImplementation(headersThenStalledBody)
  const client = new ThreaApiClient({
    baseUrl: "https://app.threa.io",
    workspaceId: "ws_1",
    apiKey: "threa_uk_secret",
    timeoutMs: 20,
  })

  const error = (await client.get("/me").catch((e) => e)) as ThreaApiError
  expect({ isApiError: error instanceof ThreaApiError, code: error.code }).toEqual({
    isApiError: true,
    code: "TIMEOUT",
  })
})
