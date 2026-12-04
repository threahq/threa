import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LargeUploadError, uploadFileInParts, type LargeUploadTarget } from "./large-upload"

const WORKSPACE_URL = "https://threa.test/api/v1/workspaces/ws_1"
const PART = 10

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function tempFile(bytes: Uint8Array): string {
  const dir = mkdtempSync(join(tmpdir(), "large-upload-"))
  tempDirs.push(dir)
  const path = join(dir, "big.bin")
  writeFileSync(path, bytes)
  return path
}

function fileBytes(size: number): Uint8Array {
  return Uint8Array.from({ length: size }, (_, i) => i % 251)
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

const ATTACHMENT = {
  id: "attach_1",
  filename: "big.bin",
  mimeType: "application/octet-stream",
  processingStatus: "pending",
  createdAt: "2026-12-04T10:00:00.000Z",
}

interface Put {
  partNumber: number
  attempt: number
  body: Uint8Array
  headers: Record<string, string>
}

interface FakeServerOptions {
  sizeBytes: number
  held?: number[]
  start?: () => Response | undefined
  sign?: (call: number) => Response | undefined
  put?: (put: Put) => Response | Promise<Response | undefined> | undefined
  complete?: (call: number, stored: Map<number, Uint8Array>) => Response | undefined
}

function fakeServer(opts: FakeServerOptions) {
  const partCount = Math.ceil(opts.sizeBytes / PART)
  const stored = new Map<number, Uint8Array>()
  for (const n of opts.held ?? []) stored.set(n, new Uint8Array())
  const puts: Put[] = []
  const signed: number[][] = []
  const attempts = new Map<number, number>()
  let completes = 0
  const requests: string[] = []
  const sizeOf = (n: number) => Math.min(PART, opts.sizeBytes - (n - 1) * PART)

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    if (url.startsWith("https://storage.test/")) {
      const partNumber = Number(url.split("/").pop())
      const attempt = (attempts.get(partNumber) ?? 0) + 1
      attempts.set(partNumber, attempt)
      const put = { partNumber, attempt, body: new Uint8Array(await new Response(init!.body).arrayBuffer()), headers }
      puts.push(put)
      const custom = await opts.put?.(put)
      if (custom) return custom
      stored.set(partNumber, put.body)
      return new Response(null, { status: 200 })
    }
    expect(headers.authorization).toBe("Bearer threa_bk_test")
    const path = url.slice(WORKSPACE_URL.length)
    if (path === "/attachments/uploads") {
      expect(JSON.parse(String(init!.body))).toEqual({
        filename: "big.bin",
        mimeType: "application/octet-stream",
        sizeBytes: opts.sizeBytes,
      })
      return (
        opts.start?.() ??
        json(201, {
          data: { attachment: { ...ATTACHMENT, sizeBytes: opts.sizeBytes }, partSizeBytes: PART, partCount },
        })
      )
    }
    if (path === "/attachments/attach_1/parts") {
      const { partNumbers } = JSON.parse(String(init!.body)) as { partNumbers: number[] }
      signed.push(partNumbers)
      const custom = opts.sign?.(signed.length)
      if (custom) return custom
      return json(200, {
        data: {
          parts: partNumbers.map((n) => ({ partNumber: n, url: `https://storage.test/${n}`, sizeBytes: sizeOf(n) })),
          uploaded: [...stored.keys()].map((n) => ({ partNumber: n, sizeBytes: sizeOf(n) })),
          expiresIn: 3600,
        },
      })
    }
    if (path === "/attachments/attach_1/complete") {
      completes++
      const custom = opts.complete?.(completes, stored)
      if (custom) return custom
      return json(201, { data: { ...ATTACHMENT, sizeBytes: opts.sizeBytes, processingStatus: "completed" } })
    }
    throw new Error(`unexpected request ${url}`)
  }) as typeof fetch

  const starts = () => requests.filter((url) => url.endsWith("/attachments/uploads")).length
  const counted = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(String(input))
    return fetchImpl(input, init)
  }) as typeof fetch
  return { fetchImpl: counted, puts, signed, stored, requests, starts, completes: () => completes }
}

function target(fetchImpl: typeof fetch, sleeps: number[] = []): LargeUploadTarget {
  return {
    workspaceUrl: WORKSPACE_URL,
    apiKey: "threa_bk_test",
    fetch: fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
  }
}

function fileFor(path: string, sizeBytes: number) {
  return { path, filename: "big.bin", mimeType: "application/octet-stream", sizeBytes }
}

async function rejection(promise: Promise<unknown>): Promise<LargeUploadError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(LargeUploadError)
    return error as LargeUploadError
  }
  throw new Error("expected the upload to fail")
}

describe("uploadFileInParts", () => {
  test("should send each part's exact byte range to its signed URL and complete", async () => {
    const bytes = fileBytes(45)
    const server = fakeServer({ sizeBytes: 45 })

    const result = await uploadFileInParts(target(server.fetchImpl), fileFor(tempFile(bytes), 45))

    expect(result).toEqual({ ...ATTACHMENT, sizeBytes: 45, processingStatus: "completed" })
    expect(Object.fromEntries([...server.stored].sort(([a], [b]) => a - b))).toEqual({
      1: bytes.slice(0, 10),
      2: bytes.slice(10, 20),
      3: bytes.slice(20, 30),
      4: bytes.slice(30, 40),
      5: bytes.slice(40, 45),
    })
    expect(server.puts.every((put) => put.headers.authorization === undefined)).toBe(true)
  })

  test("should sign at most 16 part numbers per call", async () => {
    const server = fakeServer({ sizeBytes: 200 })

    await uploadFileInParts(target(server.fetchImpl), fileFor(tempFile(fileBytes(200)), 200))

    expect(server.signed).toEqual([Array.from({ length: 16 }, (_, i) => i + 1), [17, 18, 19, 20]])
  })

  test("should skip parts the server already holds", async () => {
    const server = fakeServer({ sizeBytes: 45, held: [2, 4] })

    await uploadFileInParts(target(server.fetchImpl), fileFor(tempFile(fileBytes(45)), 45))

    expect(server.puts.map((put) => put.partNumber).sort()).toEqual([1, 3, 5])
  })

  test("should sign again and retry when a part PUT fails", async () => {
    const server = fakeServer({
      sizeBytes: 30,
      put: (put) => {
        if (put.partNumber === 2 && put.attempt === 1) return new Response("expired", { status: 403 })
        if (put.partNumber === 3 && put.attempt === 1) throw new TypeError("fetch failed")
        return undefined
      },
    })

    await uploadFileInParts(target(server.fetchImpl), fileFor(tempFile(fileBytes(30)), 30))

    expect({ signed: server.signed.sort(), stored: [...server.stored.keys()].sort() }).toEqual({
      signed: [[1, 2, 3], [2], [3]],
      stored: [1, 2, 3],
    })
  })

  test("should give up on a part after the third try", async () => {
    const server = fakeServer({
      sizeBytes: 20,
      put: (put) => (put.partNumber === 2 ? new Response("busy", { status: 503 }) : undefined),
    })

    const error = await rejection(uploadFileInParts(target(server.fetchImpl), fileFor(tempFile(fileBytes(20)), 20)))

    expect({
      status: error.status,
      code: error.code,
      message: error.message,
      tries: server.puts.filter((put) => put.partNumber === 2).length,
    }).toEqual({ status: 503, code: "STORAGE", message: "Storage refused part 2 (503)", tries: 3 })
    expect(server.completes()).toBe(0)
  })

  test("should fail at once on a 400 from a part PUT", async () => {
    const server = fakeServer({
      sizeBytes: 20,
      put: (put) => (put.partNumber === 1 ? new Response("bad", { status: 400 }) : undefined),
    })

    const error = await rejection(uploadFileInParts(target(server.fetchImpl), fileFor(tempFile(fileBytes(20)), 20)))

    expect({
      status: error.status,
      code: error.code,
      message: error.message,
      tries: server.puts.filter((put) => put.partNumber === 1).length,
    }).toEqual({ status: 400, code: "STORAGE", message: "Storage refused part 1 (400)", tries: 1 })
  })

  test("should fail with FILE_CHANGED when the file shrinks mid-upload", async () => {
    const path = tempFile(fileBytes(30))
    const server = fakeServer({
      sizeBytes: 30,
      put: (put) => {
        if (put.partNumber === 1) truncateSync(path, 5)
        return new Response("expired", { status: 403 })
      },
    })
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) !== "https://storage.test/1") await new Promise((resolve) => setTimeout(resolve, 20))
      return server.fetchImpl(input, init)
    }) as typeof fetch

    const error = await rejection(uploadFileInParts(target(fetchImpl), fileFor(path, 30)))

    expect({ code: error.code, completes: server.completes() }).toEqual({ code: "FILE_CHANGED", completes: 0 })
  })

  test("should stop sibling part uploads when one part fails", async () => {
    let siblingAborted = false
    const server = fakeServer({
      sizeBytes: 20,
      put: (put) => {
        if (put.partNumber === 1) return new Response("bad", { status: 400 })
        return undefined
      },
    })
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === "https://storage.test/2") {
        return new Promise<Response>((_, reject) => {
          const abort = () => {
            siblingAborted = true
            reject(new DOMException("aborted", "AbortError"))
          }
          if (init!.signal!.aborted) abort()
          init!.signal!.addEventListener("abort", abort)
        })
      }
      return server.fetchImpl(input, init)
    }) as typeof fetch

    const error = await rejection(uploadFileInParts(target(fetchImpl), fileFor(tempFile(fileBytes(20)), 20)))

    expect({ status: error.status, siblingAborted }).toEqual({ status: 400, siblingAborted: true })
  })

  test("should upload the missing parts and complete again when the server reports parts missing", async () => {
    const server = fakeServer({
      sizeBytes: 30,
      complete: (call, stored) => {
        if (call > 1) return undefined
        stored.delete(2)
        return json(409, { error: "Parts missing", code: "PARTS_MISSING", details: { missingPartNumbers: [2] } })
      },
    })

    await uploadFileInParts(target(server.fetchImpl), fileFor(tempFile(fileBytes(30)), 30))

    expect({ puts: server.puts.map((put) => put.partNumber).sort(), completes: server.completes() }).toEqual({
      puts: [1, 2, 2, 3],
      completes: 2,
    })
  })

  test("should report the limit when the start is rejected with maxSizeBytes", async () => {
    const server = fakeServer({
      sizeBytes: 45,
      start: () =>
        json(400, {
          error: "File too large",
          code: "ATTACHMENT_TOO_LARGE",
          details: { maxSizeBytes: 100 * 1024 * 1024 },
        }),
    })

    const error = await rejection(uploadFileInParts(target(server.fetchImpl), fileFor(tempFile(fileBytes(45)), 45)))

    expect({ status: error.status, code: error.code, message: error.message }).toEqual({
      status: 400,
      code: "ATTACHMENT_TOO_LARGE",
      message: "Over the 100 MB limit",
    })
  })

  test("should wait and retry a rate-limited JSON call", async () => {
    const sleeps: number[] = []
    const server = fakeServer({
      sizeBytes: 20,
      sign: (call) => (call === 1 ? json(429, { error: "Too many requests" }) : undefined),
    })

    await uploadFileInParts(target(server.fetchImpl, sleeps), fileFor(tempFile(fileBytes(20)), 20))

    expect({ signs: server.signed.length, sleeps }).toEqual({ signs: 2, sleeps: [2_000] })
  })

  test("should retry a sign call that fails with a 502 and finish", async () => {
    const sleeps: number[] = []
    const server = fakeServer({
      sizeBytes: 20,
      sign: (call) => (call === 1 ? new Response("bad gateway", { status: 502 }) : undefined),
    })

    await uploadFileInParts(target(server.fetchImpl, sleeps), fileFor(tempFile(fileBytes(20)), 20))

    expect({ signs: server.signed.length, sleeps, stored: [...server.stored.keys()].sort() }).toEqual({
      signs: 2,
      sleeps: [2_000],
      stored: [1, 2],
    })
  })

  test("should treat a complete whose first response was lost as finished when the repeat succeeds", async () => {
    const server = fakeServer({
      sizeBytes: 20,
      complete: (call) => {
        if (call === 1) throw new TypeError("fetch failed")
        return undefined
      },
    })

    const result = await uploadFileInParts(target(server.fetchImpl), fileFor(tempFile(fileBytes(20)), 20))

    expect({ result, completes: server.completes() }).toEqual({
      result: { ...ATTACHMENT, sizeBytes: 20, processingStatus: "completed" },
      completes: 2,
    })
  })

  test("should not retry a start that fails with a 502", async () => {
    const server = fakeServer({ sizeBytes: 20, start: () => new Response("bad gateway", { status: 502 }) })

    const error = await rejection(uploadFileInParts(target(server.fetchImpl), fileFor(tempFile(fileBytes(20)), 20)))

    expect({ status: error.status, starts: server.starts() }).toEqual({ status: 502, starts: 1 })
  })

  test("should wait for Retry-After when a rate-limited response sends one", async () => {
    const sleeps: number[] = []
    const server = fakeServer({
      sizeBytes: 20,
      sign: (call) =>
        call === 1
          ? new Response(JSON.stringify({ error: "Rate limit exceeded" }), {
              status: 429,
              headers: { "retry-after": "7" },
            })
          : undefined,
    })

    await uploadFileInParts(target(server.fetchImpl, sleeps), fileFor(tempFile(fileBytes(20)), 20))

    expect(sleeps).toEqual([7_000])
  })

  test("should keep the part URL out of the error when a part PUT fails on the network", async () => {
    const partUrl = "https://storage.test/2?X-Amz-Signature=secret"
    const server = fakeServer({ sizeBytes: 20 })
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).startsWith("https://storage.test/")) {
        throw Object.assign(new TypeError(`Unable to connect. Is the computer able to access the url? ${partUrl}`), {
          path: partUrl,
        })
      }
      const response = await server.fetchImpl(input, init)
      if (!String(input).endsWith("/parts")) return response
      const body = (await response.json()) as { data: { parts: { url: string }[] } }
      for (const part of body.data.parts) part.url = partUrl
      return json(200, body)
    }) as typeof fetch

    const error = await rejection(uploadFileInParts(target(fetchImpl), fileFor(tempFile(fileBytes(20)), 20)))

    const exposed = JSON.stringify({ ...error, message: error.message, cause: String(error.cause) })
    expect({ code: error.code, status: error.status, leaks: exposed.includes("X-Amz-Signature") }).toEqual({
      code: "NETWORK",
      status: 0,
      leaks: false,
    })
    expect(error.message).toStartWith("Network error while uploading part ")
  })

  test("should not call the server when the file cannot be opened", async () => {
    const server = fakeServer({ sizeBytes: 20 })

    await expect(
      uploadFileInParts(target(server.fetchImpl), fileFor(join(tmpdir(), "large-upload-missing.bin"), 20))
    ).rejects.toThrow()

    expect(server.requests).toEqual([])
  })

  test("should fail when the file is shorter than announced", async () => {
    const server = fakeServer({ sizeBytes: 45 })

    const error = await rejection(uploadFileInParts(target(server.fetchImpl), fileFor(tempFile(fileBytes(38)), 45)))

    expect({ code: error.code, message: error.message, requests: server.requests }).toEqual({
      code: "FILE_CHANGED",
      message: "big.bin changed while uploading: it is 38 bytes, not 45",
      requests: [],
    })
  })

  test("should never have more than 4 parts in flight", async () => {
    let inFlight = 0
    let peak = 0
    const server = fakeServer({
      sizeBytes: 120,
      put: async () => {
        inFlight++
        peak = Math.max(peak, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 5))
        inFlight--
        return undefined
      },
    })

    await uploadFileInParts(target(server.fetchImpl), fileFor(tempFile(fileBytes(120)), 120))

    expect({ peak, stored: server.stored.size }).toEqual({ peak: 4, stored: 12 })
  })
})
