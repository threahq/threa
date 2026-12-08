import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, statSync } from "node:fs"
import { createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sql } from "@threahq/backend-common"
import { startMemoryTestApp, until, type MemoryTestApp } from "../../../memory/tests/app"
import { Browser, hiddenField } from "../../../memory/tests/browser"
import { SLACK_USER_SCOPES } from "../../src/oauth/service"
import { MemoryIngestClient } from "../../src/target/memory-ingest-client"
import { startBridgeTestApp, SYNTHETIC_TENANT_ID, type BridgeTestApp } from "../app"
import { startFakeSlack, type FakeSlack } from "../support/fake-slack"
import {
  installSyntheticTokens,
  routeSyntheticWorkspace,
  syntheticToken,
  type SyntheticWorkspace,
} from "../support/synthetic-workspace"

// The one test that crosses apps: synthetic signed Slack events go through the bridge into the real memory service
// (stub AI, no paid call), and the published `memory` CLI reads them back and signs in through the bridge.
const MEMORY_BIN = join(import.meta.dir, "..", "..", "..", "..", "packages", "cli", "src", "memory-cli.ts")
const MEMORY_TEST_DATABASE_URL =
  process.env.MEMORY_TEST_DATABASE_URL ?? "postgresql://threa:threa@localhost:5455/threa_memory_test"
const QUIET_GATES_PASSED_MS = 2 * 60 * 60 * 1000

const LAUNCH_EDITED = "Synthetic launch moves to the third week of the quarter"
const LAUNCH_ORIGINAL = "Synthetic launch moves to the second week of the quarter"
const DELETED = "Synthetic draft note that will be deleted"
const SECRET = "Synthetic secret budget is capped at forty units"
const LAUNCH_PERMALINK = "https://synthetic-team.slack.com/archives/C0SYNTH01/p1765000000000100"

interface BinResult {
  exitCode: number
  stdout: string
  stderr: string
}

interface ListedMemo {
  memo: { id: string; title: string }
}

/**
 * Two ports free at once. Memory and the bridge each name the other in their configuration (sign-in page, finish
 * origin), and memory names itself, so both ports are chosen before either service starts.
 */
async function freePorts(): Promise<[number, number]> {
  const open = () =>
    new Promise<Server>((resolve) => {
      const server = createServer()
      server.listen(0, () => resolve(server))
    })
  const servers = [await open(), await open()]
  const ports = servers.map((server) => (server.address() as { port: number }).port)
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
  return [ports[0]!, ports[1]!]
}

/** Collects `stream` as text while it arrives: `read()` is the text so far, `done` all of it once the stream ends. */
function collectText(stream: ReadableStream<Uint8Array>): { read: () => string; done: Promise<string> } {
  const decoder = new TextDecoder()
  let text = ""
  const done = (async () => {
    for await (const chunk of stream) text += decoder.decode(chunk, { stream: true })
    return text
  })()
  return { read: () => text, done }
}

const SIGN_IN_USER = "U0SYNTHA4"

describe("Slack to the memory CLI", () => {
  let memoryApp: MemoryTestApp
  let bridge: BridgeTestApp
  let fakeSlack: FakeSlack
  let workspace: SyntheticWorkspace
  let workspaceId: string
  let home: string
  let memoryUrl: string
  let bridgeUrl: string

  const run = async (args: string[], env: Record<string, string>): Promise<BinResult> => {
    const proc = Bun.spawn([process.execPath, MEMORY_BIN, ...args], {
      env: { PATH: process.env.PATH, HOME: home, ...env },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    return { exitCode, stdout, stderr }
  }

  const memory = (personalKey: string, args: string[]) =>
    run(args, { MEMORY_BASE_URL: memoryUrl, MEMORY_API_KEY: personalKey, MEMORY_WORKSPACE_ID: workspaceId })

  const ok = <T>(result: BinResult): T => {
    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" })
    return JSON.parse(result.stdout) as T
  }

  async function settled(eventId: string): Promise<string> {
    const deadline = Date.now() + 20_000
    for (;;) {
      const result = await bridge.db.pool.query<{ status: string; last_error: string | null }>(sql`
        SELECT status, last_error FROM slack_events WHERE tenant_id = ${SYNTHETIC_TENANT_ID} AND event_id = ${eventId}
      `)
      const row = result.rows[0]
      if (row && row.status !== "received") return row.last_error ? `${row.status}: ${row.last_error}` : row.status
      if (Date.now() > deadline) throw new Error(`Event ${eventId} did not settle`)
      await Bun.sleep(50)
    }
  }

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "bridge-scenario-home-"))
    const [memoryPort, bridgePort] = await freePorts()
    memoryUrl = `http://127.0.0.1:${memoryPort}`
    bridgeUrl = `http://127.0.0.1:${bridgePort}`
    memoryApp = await startMemoryTestApp("bridge_scenario", {
      databaseUrl: MEMORY_TEST_DATABASE_URL,
      now: () => new Date(Date.now() + QUIET_GATES_PASSED_MS),
      port: memoryPort,
      connect: { publicUrl: memoryUrl, signInUrl: `${bridgeUrl}/slack/connect` },
    })
    let integrationKey: string
    ;({ workspaceId, integrationKey } = await memoryApp.createWorkspace())
    fakeSlack = startFakeSlack()
    workspace = routeSyntheticWorkspace(fakeSlack)
    // Cy is a full member here: memory gives guests no personal key, and the private channel's non-member needs one.
    workspace.users.set("U0SYNTHA3", { ...workspace.users.get("U0SYNTHA3"), is_restricted: false })
    bridge = await startBridgeTestApp("scenario", {
      target: new MemoryIngestClient({ baseUrl: memoryUrl, integrationKey }),
      slackBaseUrl: fakeSlack.baseUrl,
      publicUrl: bridgeUrl,
      memoryPublicUrl: memoryUrl,
      port: bridgePort,
    })
    await installSyntheticTokens(bridge.db.pool, ["U0SYNTHA1", "U0SYNTHA2"])
  })

  afterAll(async () => {
    await bridge?.stop()
    await fakeSlack?.stop()
    await memoryApp?.stop()
    rmSync(home, { recursive: true, force: true })
  })

  test("a memo carries the Slack permalink and the edited text; the deleted and the private stay hidden", async () => {
    const events = (await Bun.file(new URL("../fixtures/scenario/events.json", import.meta.url)).json()) as Array<{
      event_id: string
    }>
    const outcomes: Record<string, string> = {}
    for (const event of events) {
      const response = await bridge.postEvent(JSON.stringify(event))
      expect(response.status).toBe(200)
      outcomes[event.event_id] = await settled(event.event_id)
    }
    await memoryApp.memory.drain()

    const ada = await memoryApp.personalKeyFor(workspaceId, "slack:U0SYNTHA1")
    const cy = await memoryApp.personalKeyFor(workspaceId, "slack:U0SYNTHA3")
    const adaTitles = ok<{ data: ListedMemo[] }>(await memory(ada, ["list", "--json"])).data.map((r) => r.memo)
    const launch = adaTitles.find((memo) => memo.title === LAUNCH_EDITED)
    const secret = adaTitles.find((memo) => memo.title === SECRET)
    const fetched = ok<{ data: { sourceMessages: Array<{ content: string; permalink: string | null }> } }>(
      await memory(ada, ["get", launch?.id ?? "missing", "--json"])
    )
    const cyTitles = ok<{ data: ListedMemo[] }>(await memory(cy, ["list", "--json"])).data.map((r) => r.memo.title)
    const cyGet = await memory(cy, ["get", secret?.id ?? "missing", "--json"])

    expect({
      outcomes,
      adaSees: {
        launch: launch !== undefined,
        original: adaTitles.some((memo) => memo.title === LAUNCH_ORIGINAL),
        deleted: adaTitles.some((memo) => memo.title === DELETED),
        secret: secret !== undefined,
      },
      sources: fetched.data.sourceMessages,
      cySees: { secret: cyTitles.includes(SECRET), launch: cyTitles.includes(LAUNCH_EDITED) },
      cyGet: { exitCode: cyGet.exitCode, code: JSON.parse(cyGet.stderr || "{}").code },
    }).toEqual({
      outcomes: {
        Ev0SYNTHS001: "delivered",
        Ev0SYNTHS002: "delivered",
        Ev0SYNTHS003: "delivered",
        Ev0SYNTHS004: "delivered",
        Ev0SYNTHS005: "delivered",
        Ev0SYNTHS006: "delivered",
      },
      adaSees: { launch: true, original: false, deleted: false, secret: true },
      sources: [expect.objectContaining({ content: LAUNCH_EDITED, permalink: LAUNCH_PERMALINK })],
      cySees: { secret: false, launch: true },
      cyGet: { exitCode: 1, code: "NOT_FOUND" },
    })
  })

  test("memory connect signs a person memory never met in through the bridge and saves a key that works", async () => {
    workspace.users.set(SIGN_IN_USER, {
      ...workspace.users.get("U0SYNTHA2"),
      id: SIGN_IN_USER,
      name: "dee",
      real_name: "Dee Synthetic",
      profile: { display_name: "Dee", real_name: "Dee Synthetic" },
    })
    fakeSlack.route("oauth.v2.access", () => ({
      ok: true,
      authed_user: {
        id: SIGN_IN_USER,
        scope: SLACK_USER_SCOPES.join(","),
        access_token: syntheticToken(SIGN_IN_USER),
        token_type: "user",
      },
      team: { id: SYNTHETIC_TENANT_ID },
      enterprise: null,
    }))
    const identityOf = async () => {
      const result = await memoryApp.db.pool.query<{ user_id: string }>(sql`
        SELECT user_id FROM user_external_identities
        WHERE workspace_id = ${workspaceId} AND provider = 'slack' AND external_user_id = ${SIGN_IN_USER}
      `)
      return result.rows[0]?.user_id ?? null
    }
    const knownBefore = await identityOf()
    const configPath = join(home, "connect", "memory.json")
    const cli = Bun.spawn([process.execPath, MEMORY_BIN, "connect", "--url", memoryUrl, "--json"], {
      env: { PATH: process.env.PATH, HOME: home, MEMORY_CONFIG: configPath },
      stdout: "pipe",
      stderr: "pipe",
    })
    const cliStderr = collectText(cli.stderr)
    const cliDone = Promise.all([new Response(cli.stdout).text(), cliStderr.done, cli.exited])
    const verificationUrl = await until(() => cliStderr.read().match(/Open (\S+)\n/)?.[1] ?? null)

    const browser = new Browser(memoryUrl)
    const confirmPage = await browser.request("GET", verificationUrl)
    const continuePage = await browser.request("POST", "/connect", {
      code: hiddenField(confirmPage.html, "code"),
      csrf: hiddenField(confirmPage.html, "csrf"),
    })
    const refresh = continuePage.html.match(/<meta http-equiv="refresh" content="0;url=([^"]+)">/)?.[1]
    const signIn = await browser.request("GET", (refresh ?? "").replaceAll("&amp;", "&"))
    const slackState = new URL(signIn.headers.get("location") ?? "").searchParams.get("state") ?? ""
    const callback = await browser.request(
      "GET",
      `${bridgeUrl}/slack/oauth/callback?${new URLSearchParams({ code: "synthetic-code", state: slackState })}`
    )
    const finish = await browser.request("GET", callback.headers.get("location") ?? "")
    const [stdout, stderr, exitCode] = await cliDone

    const userId = await identityOf()
    const whoami = await run(["whoami", "--json"], { MEMORY_CONFIG: configPath })

    expect({
      unknownBefore: knownBefore === null,
      hops: {
        confirm: confirmPage.status,
        continue: continuePage.status,
        signIn: `${signIn.status} ${new URL(signIn.headers.get("location") ?? "").origin}`,
        callback: `${callback.status} ${callback.headers.get("location")?.split("?")[0]}`,
        finish: finish.status,
      },
      cli: { exitCode, stderr, result: JSON.parse(stdout) },
      configMode: statSync(configPath).mode & 0o777,
      whoami: { exitCode: whoami.exitCode, principal: JSON.parse(whoami.stdout || "{}").principal },
    }).toEqual({
      unknownBefore: true,
      hops: {
        confirm: 200,
        continue: 200,
        signIn: "302 https://slack.com",
        callback: `302 ${memoryUrl}/connect/finish`,
        finish: 200,
      },
      cli: {
        exitCode: 0,
        stderr: expect.stringMatching(
          /^Open \S+\nand continue if the page shows the code [A-Z0-9-]+, then sign in\.\n/
        ),
        result: { baseUrl: memoryUrl, workspaceId, userId, configPath },
      },
      configMode: 0o600,
      whoami: { exitCode: 0, principal: { kind: "user", workspaceId, userId } },
    })
    expect(userId).toStartWith("usr_")
  })
})
