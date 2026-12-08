import { afterEach, expect, spyOn, test } from "bun:test"
import { run } from "./cli"

import { fetchByPath, jsonResponse, TEST_CONFIG } from "./test-support"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => {
  fetchSpy.mockReset()
})

function calledPaths(): string[] {
  return fetchSpy.mock.calls.map((call) => new URL(String(call[0]))).map((u) => `${u.pathname}${u.search}`)
}

test("whoami --json emits the /me principal with binding info to stdout, exit 0", async () => {
  fetchSpy.mockResolvedValue(
    jsonResponse(200, {
      data: { kind: "user", userId: "usr_1", apiVersion: { resolved: "2026-07-01" } },
    })
  )

  const result = await run(["whoami", "--json"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(0)
  expect(result.stderr).toBe("")
  const payload = JSON.parse(result.stdout) as {
    principal: { kind: string; apiVersion?: unknown }
    baseUrl: string
    workspaceId: string
  }
  expect(payload.principal.kind).toBe("user")
  expect(payload.principal.apiVersion).toBeDefined()
  expect(payload.baseUrl).toBe("https://app.threa.io")
  expect(payload.workspaceId).toBe("ws_1")
})

test("output flags are position-independent: --json and -o work anywhere in argv", async () => {
  fetchSpy.mockImplementation(fetchByPath(() => jsonResponse(200, { data: { kind: "user", userId: "usr_1" } })))

  for (const argv of [
    ["--json", "whoami"],
    ["whoami", "--json"],
    ["-o", "json", "whoami"],
    ["whoami", "-o", "json"],
    ["-o=json", "whoami"],
    ["--output=json", "whoami"],
  ]) {
    const result = await run(argv, { config: TEST_CONFIG })
    expect(result.exitCode).toBe(0)
    expect(() => JSON.parse(result.stdout)).not.toThrow()
  }
})

test("an invalid -o value is a usage error (exit 2)", async () => {
  const result = await run(["whoami", "-o", "yaml"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(2)
  const err = JSON.parse(result.stderr) as { code: string; message: string }
  expect(err.code).toBe("USAGE")
  expect(err.message).toContain("json")
  expect(fetchSpy).not.toHaveBeenCalled()
})

test("stream #slug resolves the channel then reads the stream and its messages", async () => {
  fetchSpy.mockImplementation(
    fetchByPath((path) => {
      if (path.endsWith("/messages")) return jsonResponse(200, { data: [], hasMore: false })
      if (path.endsWith("/streams/stream_1")) return jsonResponse(200, { data: { id: "stream_1", slug: "eng" } })
      if (path.endsWith("/streams")) return jsonResponse(200, { data: [{ id: "stream_1", slug: "eng" }] })
      return jsonResponse(404, { error: "unexpected", code: "NOT_FOUND" })
    })
  )

  const result = await run(["streams", "read", "#eng", "--json"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(0)
  const payload = JSON.parse(result.stdout) as { stream: { id: string } }
  expect(payload.stream.id).toBe("stream_1")
  expect(calledPaths().some((p) => p.includes("/streams?") && p.includes("query=eng"))).toBe(true)
  expect(calledPaths()).toContain("/api/v1/workspaces/ws_1/streams/stream_1")
})

test("search rejects a filter the chosen what does not support: exit 1, stderr JSON, no HTTP", async () => {
  const result = await run(["search", "x", "--what", "attachments", "--type", "channel"], {
    config: TEST_CONFIG,
  })

  expect(result.exitCode).toBe(1)
  expect(result.stdout).toBe("")
  const err = JSON.parse(result.stderr) as { code: string; message: string }
  expect(err.code).toBe("UNSUPPORTED_FILTER")
  expect(err.message).toContain("type")
  expect(fetchSpy).not.toHaveBeenCalled()
})

test("search --limit is capped per --what: 50 for messages and attachments, 100 for memos, before any request", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, { data: [] }))
  const outcome = async (what: string, limit: string) => {
    const result = await run(["search", "x", "--what", what, "--limit", limit, "--json"], { config: TEST_CONFIG })
    return result.exitCode === 0 ? 0 : (JSON.parse(result.stderr) as { message: string }).message
  }

  expect({
    messages: await outcome("messages", "51"),
    attachments: await outcome("attachments", "51"),
    memos: await outcome("memos", "100"),
    memosOver: await outcome("memos", "101"),
    requests: fetchSpy.mock.calls.length,
  }).toEqual({
    messages: '--limit must be an integer from 1 to 50, got "51"',
    attachments: '--limit must be an integer from 1 to 50, got "51"',
    memos: 0,
    memosOver: '--limit must be an integer from 1 to 100, got "101"',
    requests: 1,
  })
})

test("unknown command exits 2 with the command list on stderr", async () => {
  const result = await run(["frobnicate"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(2)
  const err = JSON.parse(result.stderr) as { code: string; hint?: string }
  expect(err.code).toBe("UNKNOWN_COMMAND")
  expect(err.hint).toContain("Commands:")
  expect(fetchSpy).not.toHaveBeenCalled()
})

test("an unknown flag is a usage error (exit 2) carrying the command usage", async () => {
  const result = await run(["whoami", "--bogus"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(2)
  const err = JSON.parse(result.stderr) as { code: string; hint?: string }
  expect(err.code).toBe("USAGE")
  expect(err.hint).toContain("threa whoami")
})

test("an API error surfaces as exit 1 with the scope hint on 404", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(404, { error: "gone", code: "NOT_FOUND" }))

  const result = await run(["memos", "get", "memo_x", "--json"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(1)
  const err = JSON.parse(result.stderr) as { code: string; hint?: string }
  expect(err.code).toBe("NOT_FOUND")
  expect(err.hint).toMatch(/scope/i)
})

test("a declared principal that does not match the key exits 1 before the command runs", async () => {
  fetchSpy.mockImplementation(fetchByPath(() => jsonResponse(200, { data: { kind: "user", userId: "usr_1" } })))

  const result = await run(["whoami"], { config: { ...TEST_CONFIG, principal: "bot" } })

  expect(result.exitCode).toBe(1)
  expect(result.stdout).toBe("")
  expect(JSON.parse(result.stderr)).toEqual({
    code: "ERROR",
    message: 'threa: config declares principal "bot" but the key belongs to user usr_1 (INV-11)',
  })
})

test("streams archive posts to the stream's archive route and renders its new state", async () => {
  fetchSpy.mockResolvedValue(
    jsonResponse(200, { data: { id: "stream_1", displayName: "Notes", archivedAt: "2026-09-18T10:00:00.000Z" } })
  )

  const result = await run(["streams", "archive", "stream_1"], { config: TEST_CONFIG })

  expect({
    exitCode: result.exitCode,
    stdout: result.stdout.trim(),
    method: fetchSpy.mock.calls[0]?.[1]?.method,
    paths: calledPaths(),
  }).toEqual({
    exitCode: 0,
    stdout: "stream_1  Notes  archived 2026-09-18T10:00:00.000Z",
    method: "POST",
    paths: ["/api/v1/workspaces/ws_1/streams/stream_1/archive"],
  })
})
