import { expect, test } from "bun:test"
import { DEFAULT_SERVICE_NOTICE, SERVICE_NOTICE_VERSION_HEADER } from "../apps/frontend/service-notice/contract"
import { runNotice } from "./notice"

const env = { NOTICE_ACCESS_CLIENT_ID: "test-id", NOTICE_ACCESS_CLIENT_SECRET: "test-secret" }

function snapshot(message: string | null, version: string): Response {
  return Response.json({ message }, { headers: { [SERVICE_NOTICE_VERSION_HEADER]: `"${version}"` } })
}

test("status and previews are public reads with unquoted versions", async () => {
  const options = {
    env,
    fetch: async (url: string, init: RequestInit) => {
      expect(url).toBe("https://app.threa.io/service-status.json")
      expect(init.method ?? "GET").toBe("GET")
      expect([...new Headers(init.headers)]).toEqual([])
      expect(init.redirect).toBe("error")
      expect(init.signal).toBeInstanceOf(AbortSignal)
      return snapshot("Current", "v1")
    },
  }

  expect(await runNotice(["status"], options)).toEqual({ exitCode: 0, output: { message: "Current", version: "v1" } })
  for (const [args, proposedMessage] of [
    [["publish"], DEFAULT_SERVICE_NOTICE],
    [["publish", "--message", "  Delayed  "], "Delayed"],
    [["clear"], null],
  ] as const) {
    expect(await runNotice(args, options)).toEqual({
      exitCode: 0,
      output: { message: "Current", proposedMessage, version: "v1", dryRun: true },
    })
  }
})

test("invalid arguments and missing credentials fail without a request", async () => {
  let requests = 0
  const fetch = async () => {
    requests++
    return snapshot(null, "v1")
  }
  for (const args of [
    [],
    ["status", "clear"],
    ["publish", "--mesage", "Delayed"],
    ["publish", "--message", "First", "--message", "Second"],
    ["clear", "--message", "Delayed"],
    ["status", "--apply", "--if-match", "v1"],
    ["publish", "--message", "two\nlines"],
    ["publish", "--message", "x".repeat(181)],
    ["publish", "--message", ""],
    ["clear", "--apply"],
    ["clear", "--if-match", "v1"],
    ["clear", "--apply", "--if-match", '"v1"'],
    ["clear", "--apply", "--if-match", "*"],
  ]) {
    expect(await runNotice(args, { env: {}, fetch })).toEqual({
      exitCode: 1,
      output: { code: "invalid_arguments", error: expect.any(String) },
    })
  }
  expect(await runNotice(["clear", "--apply", "--if-match", "v1"], { env: {}, fetch })).toEqual({
    exitCode: 1,
    output: { code: "missing_credentials", error: expect.any(String) },
  })
  expect(requests).toBe(0)
})

test("apply sends only one conditional PUT and verifies a credential-free public read", async () => {
  const requests: Request[] = []
  const result = await runNotice(["clear", "--apply", "--if-match", "v1"], {
    env,
    fetch: async (url, init) => {
      requests.push(new Request(url, init))
      return snapshot(null, "v2")
    },
  })

  expect(requests.map(({ method, url }) => [method, url])).toEqual([
    ["PUT", "https://app.threa.io/ops/service-notice"],
    ["GET", "https://app.threa.io/service-status.json"],
  ])
  expect(requests[0].headers.get("if-match")).toBe('"v1"')
  expect(requests[0].headers.get("CF-Access-Client-Id")).toBe(env.NOTICE_ACCESS_CLIENT_ID)
  expect(requests[0].headers.get("CF-Access-Client-Secret")).toBe(env.NOTICE_ACCESS_CLIENT_SECRET)
  expect(await requests[0].json()).toEqual({ message: null })
  expect([...requests[1].headers]).toEqual([])
  expect(result).toEqual({ exitCode: 0, output: { message: null, version: "v2" } })
})

test("Access denial and conflicts do not expose response bodies, retry or read back", async () => {
  for (const status of [403, 412]) {
    const methods: string[] = []
    const result = await runNotice(["publish", "--apply", "--if-match", "v1"], {
      env,
      fetch: async (_url, init) => {
        methods.push(init.method ?? "GET")
        return new Response(env.NOTICE_ACCESS_CLIENT_SECRET, { status })
      },
    })
    expect(methods).toEqual(["PUT"])
    expect(result.exitCode).toBe(1)
    expect(JSON.stringify(result.output)).not.toContain(env.NOTICE_ACCESS_CLIENT_SECRET)
    expect(result.output).toEqual({
      code: status === 403 ? "access_denied" : "conflict",
      error: expect.stringContaining(status === 403 ? "Access rejected" : "notice changed"),
    })
  }
})

test("an ambiguous write or unverified version instructs the operator to check status", async () => {
  for (const writeFails of [true, false]) {
    const methods: string[] = []
    const result = await runNotice(["clear", "--apply", "--if-match", "v1"], {
      env,
      fetch: async (_url, init) => {
        methods.push(init.method ?? "GET")
        if (writeFails) throw new Error(env.NOTICE_ACCESS_CLIENT_SECRET)
        return snapshot(null, init.method === "PUT" ? "v2" : "v3")
      },
    })
    expect(methods).toEqual(writeFails ? ["PUT"] : ["PUT", "GET"])
    expect(result.exitCode).toBe(1)
    expect(result.output).toEqual({ code: "unverified", error: expect.stringContaining("could not be verified") })
    expect(JSON.stringify(result.output)).not.toContain(env.NOTICE_ACCESS_CLIENT_SECRET)
  }
})

test("status requires a strong version in Notice-Version", async () => {
  const versionHeaders: Record<string, string>[] = [{ ETag: '"v1"' }, { [SERVICE_NOTICE_VERSION_HEADER]: 'W/"v1"' }]
  for (const headers of versionHeaders) {
    const result = await runNotice(["status"], {
      fetch: async () => Response.json({ message: null }, { headers }),
    })
    expect(result).toEqual({ exitCode: 1, output: { code: "unavailable", error: expect.any(String) } })
  }
})
