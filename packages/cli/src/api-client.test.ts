import { afterEach, expect, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ThreaApiClient, ThreaApiError } from "./api-client"
import { jsonResponse } from "./test-support"
import { toErrorShape } from "./tools/result"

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

test("post serializes the body with a json content-type", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(201, { data: { id: "msg_1" } }))
  const client = makeClient()

  await client.post("/streams/stream_1/messages", { content: "hi" })

  const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
  expect(init.method).toBe("POST")
  expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json")
  expect(init.body).toBe(JSON.stringify({ content: "hi" }))
})

test("error body maps into ThreaApiError status/code/message", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(400, { error: "bad input", code: "VALIDATION_ERROR" }))
  const client = makeClient()

  const error = (await client.get("/streams").catch((e) => e)) as ThreaApiError
  expect(error).toBeInstanceOf(ThreaApiError)
  expect(error.status).toBe(400)
  expect(error.code).toBe("VALIDATION_ERROR")
  expect(error.message).toBe("bad input")
})

test("should keep the details an error body carries so a caller can recover", async () => {
  fetchSpy.mockResolvedValue(
    jsonResponse(500, {
      error: "doc created, body not applied",
      code: "DOC_CREATE_INCOMPLETE",
      details: { docId: "stream_doc" },
    })
  )
  const client = makeClient()

  const error = await client.post("/docs", { streamId: "stream_host", title: "Plan" }).catch((e) => e)

  expect(toErrorShape(error)).toEqual({
    code: "DOC_CREATE_INCOMPLETE",
    message: "doc created, body not applied",
    details: { docId: "stream_doc" },
  })
})

test("should name each field a validation error's details list, keeping the code", async () => {
  fetchSpy.mockResolvedValue(
    jsonResponse(400, {
      error: "Invalid request body",
      code: "VALIDATION_ERROR",
      details: [
        { code: "invalid_format", path: ["after"], message: "Invalid ISO datetime" },
        { code: "too_big", path: ["limit"], message: "Too big: expected number to be <=100" },
        { code: "custom", path: [], message: "Pass a query or a filter" },
      ],
    })
  )
  const client = makeClient()

  const error = await client.post("/memos/search", { after: "x" }).catch((e) => e)

  expect(toErrorShape(error)).toEqual({
    code: "VALIDATION_ERROR",
    message:
      "Invalid request body (after: Invalid ISO datetime; limit: Too big: expected number to be <=100; " +
      "Pass a query or a filter)",
  })
})

test("404 carries the missing-scope hint", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(404, { error: "no stream", code: "NOT_FOUND" }))
  const client = makeClient()

  const error = (await client.get("/streams/stream_x").catch((e) => e)) as ThreaApiError
  expect(error.status).toBe(404)
  expect(error.hint).toMatch(/scope/i)
})

test("should not give the missing-scope hint when storage refuses a part with a 404", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cli-large-upload-"))
  const path = join(dir, "big.bin")
  writeFileSync(path, new Uint8Array(20))
  fetchSpy.mockImplementation((async (input: string | URL | Request) => {
    const url = String(input)
    if (url.startsWith("https://storage.test/")) return new Response("no such upload", { status: 404 })
    if (url.endsWith("/attachments/uploads")) {
      return jsonResponse(201, {
        data: { attachment: { id: "attach_1" }, partSizeBytes: 20, partCount: 1 },
      })
    }
    return jsonResponse(200, {
      data: { parts: [{ partNumber: 1, url: "https://storage.test/1", sizeBytes: 20 }], uploaded: [] },
    })
  }) as typeof fetch)

  try {
    const error = (await makeClient()
      .uploadFileInParts({ path, filename: "big.bin", mimeType: "application/octet-stream", sizeBytes: 20 })
      .catch((e) => e)) as ThreaApiError

    expect({ message: error.message, hint: error.hint }).toEqual({
      message: "Storage refused part 1 (404)",
      hint: undefined,
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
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

test("204 returns undefined without parsing a body", async () => {
  fetchSpy.mockResolvedValue(new Response(null, { status: 204 }))
  const client = makeClient()

  expect(await client.delete("/messages/msg_1")).toBeUndefined()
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

test("an upload's deadline grows with its size", async () => {
  const answerAfter50ms = ((_url: unknown, init?: RequestInit) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(Response.json({ data: { id: "att_1" } }, { status: 201 })), 50)
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer)
        reject(Object.assign(new Error("The operation was aborted."), { name: "AbortError" }))
      })
    })) as unknown as typeof fetch
  fetchSpy.mockImplementation(answerAfter50ms)
  const client = new ThreaApiClient({
    baseUrl: "https://app.threa.io",
    workspaceId: "ws_1",
    apiKey: "threa_uk_secret",
    timeoutMs: 20,
  })
  const form = () => new FormData()

  const [small, large] = await Promise.all([
    client.postForm("/attachments", form(), 1).catch((e: ThreaApiError) => e.code),
    client.postForm("/attachments", form(), 1024 * 1024),
  ])

  expect({ small, large }).toEqual({ small: "TIMEOUT", large: { data: { id: "att_1" } } })
})
