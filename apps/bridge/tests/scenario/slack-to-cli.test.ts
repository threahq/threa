import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sql } from "@threahq/backend-common"
import { startMemoryTestApp, type MemoryTestApp } from "../../../memory/tests/app"
import { MemoryIngestClient } from "../../src/target/memory-ingest-client"
import { startBridgeTestApp, SYNTHETIC_TENANT_ID, type BridgeTestApp } from "../app"
import { startFakeSlack, type FakeSlack } from "../support/fake-slack"
import { installSyntheticTokens, routeSyntheticWorkspace } from "../support/synthetic-workspace"

// The one test that crosses apps: synthetic signed Slack events go through the bridge into the real memory service
// (stub AI, no paid call), and the published `memory` CLI reads them back.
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

describe("Slack to the memory CLI", () => {
  let memoryApp: MemoryTestApp
  let bridge: BridgeTestApp
  let fakeSlack: FakeSlack
  let workspaceId: string
  let home: string

  const memory = async (personalKey: string, args: string[]): Promise<BinResult> => {
    const proc = Bun.spawn([process.execPath, MEMORY_BIN, ...args], {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        MEMORY_BASE_URL: memoryApp.baseUrl,
        MEMORY_API_KEY: personalKey,
        MEMORY_WORKSPACE_ID: workspaceId,
      },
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
    memoryApp = await startMemoryTestApp("bridge_scenario", {
      databaseUrl: MEMORY_TEST_DATABASE_URL,
      now: () => new Date(Date.now() + QUIET_GATES_PASSED_MS),
    })
    let integrationKey: string
    ;({ workspaceId, integrationKey } = await memoryApp.createWorkspace())
    fakeSlack = startFakeSlack()
    const workspace = routeSyntheticWorkspace(fakeSlack)
    // Cy is a full member here: memory gives guests no personal key, and the private channel's non-member needs one.
    workspace.users.set("U0SYNTHA3", { ...workspace.users.get("U0SYNTHA3"), is_restricted: false })
    bridge = await startBridgeTestApp("scenario", {
      target: new MemoryIngestClient({ baseUrl: memoryApp.baseUrl, integrationKey }),
      slackBaseUrl: fakeSlack.baseUrl,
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
})
