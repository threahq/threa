import { afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"
import { run } from "../memory-cli"
import type { MemoryIo } from "./connect"
import { FAKE_USER_CODE, startFakeMemoryService, type FakeMemoryService } from "./fake-service"

let fake: FakeMemoryService
let home: string
let configPath: string
let stderr: string[]
let sleeps: number[]
let io: MemoryIo

beforeAll(() => {
  // Earlier files in the same run leave a reset spy on global fetch; these tests talk to a real server.
  mock.restore()
})

beforeEach(() => {
  fake = startFakeMemoryService()
  home = mkdtempSync(join(tmpdir(), "memory-connect-"))
  configPath = join(home, ".threa", "memory.json")
  stderr = []
  sleeps = []
  let clock = 0
  io = {
    fetch: (input, init) => fetch(input, init),
    sleep: async (ms) => {
      sleeps.push(ms)
      clock += ms
    },
    now: () => clock,
    stderr: (text) => {
      stderr.push(text)
    },
    env: { HOME: home },
  }
})

afterEach(async () => {
  await fake.stop()
  rmSync(home, { recursive: true, force: true })
})

const pending = { status: 400, body: { error: "authorization_pending" } }
const connect = (...extra: string[]) => run(["connect", "--url", fake.config.baseUrl, ...extra], { io })
const errorOf = (result: { stderr: string }) => JSON.parse(result.stderr) as { message: string }

test("pending, slow_down, then a token: --json prints only the result and the key lands in a 0600 file", async () => {
  fake.tokenScript.push(pending, { status: 400, body: { error: "slow_down" } }, pending, fake.tokenGrant())

  const result = await connect("--json")

  expect({ exitCode: result.exitCode, stdout: JSON.parse(result.stdout), stderr: result.stderr }).toEqual({
    exitCode: 0,
    stdout: { baseUrl: fake.config.baseUrl, workspaceId: "ws_mem", userId: "usr_ada", configPath },
    stderr: "",
  })
  expect({
    file: JSON.parse(readFileSync(configPath, "utf8")),
    fileMode: statSync(configPath).mode & 0o777,
    dirMode: statSync(join(home, ".threa")).mode & 0o777,
  }).toEqual({ file: fake.config, fileMode: 0o600, dirMode: 0o700 })
  expect(sleeps).toEqual([3000, 3000, 8000, 8000])
  const tokenForm = {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: "synthetic-device-code-0123456789",
    client_id: "memory-cli",
  }
  expect(fake.requests.map(({ path, body }) => ({ path, body }))).toEqual([
    { path: "/api/oauth/device_authorization", body: { client_id: "memory-cli", host: hostname().slice(0, 100) } },
    ...Array.from({ length: 4 }, () => ({ path: "/api/oauth/token", body: tokenForm })),
  ])
  expect(stderr.join("")).toContain(`Open ${fake.config.baseUrl}/connect?code=${FAKE_USER_CODE}`)
  expect(stderr.join("")).toContain(FAKE_USER_CODE)
})

test("expired_token is exit 1 and writes no file", async () => {
  fake.tokenScript.push(pending, { status: 400, body: { error: "expired_token" } })
  const result = await connect()
  expect({ exitCode: result.exitCode, message: errorOf(result).message, file: existsSync(configPath) }).toEqual({
    exitCode: 1,
    message: "The code expired before the sign-in finished. Run `memory connect` again.",
    file: false,
  })
})

test("access_denied is exit 1 and writes no file", async () => {
  fake.tokenScript.push({ status: 400, body: { error: "access_denied" } })
  const result = await connect()
  expect({ exitCode: result.exitCode, message: errorOf(result).message, file: existsSync(configPath) }).toEqual({
    exitCode: 1,
    message:
      "The sign-in was refused: that user cannot hold a memory key, or the sign-in finished in a different browser than the one that confirmed the code. Run `memory connect` again and finish it in one browser.",
    file: false,
  })
})

test("a token whose base_url is another origin is exit 1 and the key is not saved", async () => {
  fake.tokenScript.push(fake.tokenGrant("https://attacker.example.test"))
  const result = await connect()
  expect({ exitCode: result.exitCode, message: errorOf(result).message, file: existsSync(configPath) }).toEqual({
    exitCode: 1,
    message: `The memory service named https://attacker.example.test as its address, not ${fake.config.baseUrl}; the key was not saved`,
    file: false,
  })
})

function writeOldConfig(old: { baseUrl: string; apiKey: string; workspaceId: string }) {
  mkdirSync(join(home, ".threa"), { mode: 0o700 })
  writeFileSync(configPath, JSON.stringify(old), { mode: 0o600 })
}

test("an existing config is replaced and its key revoked at its service once the new one is saved", async () => {
  writeOldConfig({ baseUrl: fake.config.baseUrl, apiKey: "mem_pk_old", workspaceId: fake.config.workspaceId })
  fake.tokenScript.push(fake.tokenGrant())

  const result = await connect()

  expect({
    exitCode: result.exitCode,
    file: JSON.parse(readFileSync(configPath, "utf8")),
    revoked: fake.revokedKeys,
    warnings: stderr.filter((line) => !line.startsWith("Open ")),
  }).toEqual({ exitCode: 0, file: fake.config, revoked: ["mem_pk_old"], warnings: [] })
  expect(result.stdout).toBe(`Signed in as usr_ada in ws_mem. Key saved to ${configPath}.\n`)
})

test("an old key that cannot be revoked only warns: the new key is saved and connect succeeds", async () => {
  writeOldConfig({ baseUrl: "http://127.0.0.1:1", apiKey: "mem_pk_old", workspaceId: "ws_old" })
  fake.tokenScript.push(fake.tokenGrant())

  const result = await connect()

  expect({
    exitCode: result.exitCode,
    file: JSON.parse(readFileSync(configPath, "utf8")),
    warning: stderr.find((line) => line.startsWith("Could not revoke")),
  }).toEqual({
    exitCode: 0,
    file: fake.config,
    warning: expect.stringContaining("Could not revoke the previous key at http://127.0.0.1:1"),
  })
})

test("a MEMORY_API_KEY or MEMORY_BASE_URL in the environment is named as overriding the file just written", async () => {
  io.env = { ...io.env, MEMORY_API_KEY: "mem_pk_env", MEMORY_BASE_URL: "https://memory.example.test" }
  fake.tokenScript.push(fake.tokenGrant())

  const result = await connect()

  expect({ exitCode: result.exitCode, warning: stderr.find((line) => line.startsWith("Warning:")) }).toEqual({
    exitCode: 0,
    warning: `Warning: MEMORY_BASE_URL and MEMORY_API_KEY are set in the environment and override ${configPath}; unset them to use the key just saved.\n`,
  })
})

test("a 503 or 429 while polling backs off five seconds and keeps polling", async () => {
  fake.tokenScript.push(
    { status: 503, body: { error: "Unavailable" } },
    { status: 429, body: { error: "Rate limit exceeded" } },
    fake.tokenGrant()
  )
  const result = await connect()
  expect({ exitCode: result.exitCode, sleeps }).toEqual({ exitCode: 0, sleeps: [3000, 8000, 13000] })
})

for (const [label, interval] of [
  ["missing", undefined],
  ["zero", 0],
  ["negative", -3],
  ["not a number", "3"],
] as const) {
  test(`an interval that is ${label} polls every five seconds (RFC 8628 §3.2 default)`, async () => {
    fake.authorizationOverrides.interval = interval
    fake.tokenScript.push(pending, fake.tokenGrant())
    const result = await connect()
    expect({ exitCode: result.exitCode, sleeps }).toEqual({ exitCode: 0, sleeps: [5000, 5000] })
  })
}

for (const [label, expiresIn] of [
  ["missing", undefined],
  ["zero", 0],
  ["negative", -900],
  ["not a number", "900"],
] as const) {
  test(`an expires_in that is ${label} is exit 1 before any poll`, async () => {
    fake.authorizationOverrides.expires_in = expiresIn
    fake.tokenScript.push(fake.tokenGrant())
    const result = await connect()
    expect({
      exitCode: result.exitCode,
      message: errorOf(result).message,
      sleeps,
      polls: fake.requests.filter(({ path }) => path === "/api/oauth/token").length,
      file: existsSync(configPath),
    }).toEqual({
      exitCode: 1,
      message: "The memory service answered the sign-in request without a valid expires_in",
      sleeps: [],
      polls: 0,
      file: false,
    })
  })
}

test("polling stops when the code expires", async () => {
  fake.tokenScript.push(pending)
  const result = await connect()
  expect({
    exitCode: result.exitCode,
    message: errorOf(result).message,
    waitedMs: sleeps.reduce((sum, ms) => sum + ms, 0),
  }).toEqual({
    exitCode: 1,
    message: "The code expired before the sign-in finished. Run `memory connect` again.",
    waitedMs: 900_000,
  })
})

test("a missing, plain-http or path-carrying --url is exit 2 before any request", async () => {
  const usage = async (argv: string[]) => {
    const result = await run(argv, { io })
    return { exitCode: result.exitCode, code: (JSON.parse(result.stderr) as { code: string }).code }
  }
  expect({
    missing: await usage(["connect"]),
    http: await usage(["connect", "--url", "http://memory.example.test"]),
    path: await usage(["connect", "--url", "https://memory.example.test/api"]),
    requests: fake.requests,
  }).toEqual({
    missing: { exitCode: 2, code: "USAGE" },
    http: { exitCode: 2, code: "USAGE" },
    path: { exitCode: 2, code: "USAGE" },
    requests: [],
  })
})
