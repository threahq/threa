import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { memoDetailSchema, type WireMemoSearchResult } from "@threahq/memory"
import type { IngestOpResult } from "@threahq/types"
import { startMemoryTestApp, type MemoryTestApp } from "../app"
import { author, container, members, message } from "../ingest-ops"

const MEMORY_BIN = join(import.meta.dir, "..", "..", "..", "..", "packages", "cli", "src", "memory-cli.ts")

const ADA = "U0SYNTHA1"
const CY = "U0SYNTHC3"
const PRIVATE = "C0SYNTH02"

const budget = message(PRIVATE, 30, ADA, "Synthetic offsite budget is capped at forty units")

const recordIdOf = (result: IngestOpResult | undefined) => (result?.status === "applied" ? result.recordId : null)

interface BinResult {
  exitCode: number
  stdout: string
  stderr: string
}

describe("the memory CLI against the real service", () => {
  let app: MemoryTestApp
  let workspaceId: string
  let keys: { ada: string; cy: string }
  let home: string

  /** Runs the published `memory` bin's source as its own process, configured only through its environment. */
  const memory = async (personalKey: string, args: string[]): Promise<BinResult> => {
    const proc = Bun.spawn([process.execPath, MEMORY_BIN, ...args], {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        MEMORY_BASE_URL: app.baseUrl,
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

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "memory-cli-home-"))
    app = await startMemoryTestApp("cli")
    let integrationKey: string
    ;({ workspaceId, integrationKey } = await app.createWorkspace())

    const ops = [
      author(ADA, "Synthetic Ada"),
      author(CY, "Synthetic Cy"),
      container(PRIVATE, "private", { name: "planning" }),
      members(PRIVATE, [ADA]),
      budget,
    ]
    const { status, body } = await app.ingest(integrationKey, ops)
    expect({ status, statuses: body.results.map((result) => result.status) }).toEqual({
      status: 200,
      statuses: ops.map(() => "applied"),
    })
    await app.memory.drain()

    keys = {
      ada: await app.personalKeyFor(workspaceId, recordIdOf(body.results[0])!),
      cy: await app.personalKeyFor(workspaceId, recordIdOf(body.results[1])!),
    }
  })

  afterAll(async () => {
    await app?.stop()
    rmSync(home, { recursive: true, force: true })
  })

  test("whoami, search, get with the permalink and recall all answer a member's key", async () => {
    const whoami = ok<{ principal: { kind: string; workspaceId: string }; workspaceId: string }>(
      await memory(keys.ada, ["whoami", "--json"])
    )
    const searched = ok<{ data: WireMemoSearchResult[] }>(
      await memory(keys.ada, ["search", "offsite budget", "--json"])
    )
    const found = searched.data.find((result) => result.memo.title === budget.markdown)!
    const fetched = ok<{ data: { sourceMessages: Array<{ content: string; permalink: string | null }> } }>(
      await memory(keys.ada, ["get", found.memo.id, "--json"])
    )
    const recalled = ok<{ data: Array<{ id: string }>; outcome: string }>(
      await memory(keys.ada, ["recall", "what is the offsite budget?", "--json"])
    )

    expect({
      principal: { kind: whoami.principal.kind, workspaceId: whoami.principal.workspaceId },
      boundTo: whoami.workspaceId,
      wireShape: memoDetailSchema.safeParse(fetched.data).success,
      sources: fetched.data.sourceMessages.map(({ content, permalink }) => ({ content, permalink })),
      recalled: recalled.data.map((memo) => memo.id),
      outcome: recalled.outcome,
    }).toEqual({
      principal: { kind: "user", workspaceId },
      boundTo: workspaceId,
      wireShape: true,
      sources: [{ content: budget.markdown, permalink: budget.permalink }],
      recalled: [found.memo.id],
      outcome: "recalled",
    })
  })

  test("messages shows a hit's author, channel, text and the permalink that opens it in its source", async () => {
    const answer = ok<{ results: Array<{ id: string }>; clusters: Array<{ conversation: { id: string } | null }> }>(
      await memory(keys.ada, ["messages", "offsite budget", "--json"])
    )
    const result = await memory(keys.ada, ["messages", "offsite budget"])

    const lines = result.stdout
      .trimEnd()
      .split("\n")
      .map((line) => line.replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/, "T").replace(/^( {2}conversation \S+):.*$/, "$1"))
    const memosAt = lines.indexOf("memos:")
    const hit = lines.slice(0, memosAt === -1 ? undefined : memosAt)
    expect({ exitCode: result.exitCode, stderr: result.stderr, hit }).toEqual({
      exitCode: 0,
      stderr: "",
      hit: [
        `${answer.results[0]!.id}  T  planning  Synthetic Ada`,
        `  ${budget.markdown}`,
        `  conversation ${answer.clusters[0]!.conversation!.id}`,
        `  ${budget.permalink}`,
      ],
    })
  })

  test("a non-member's get of the private memo exits 1 with NOT_FOUND", async () => {
    const searched = ok<{ data: WireMemoSearchResult[] }>(await memory(keys.ada, ["list", "--json"]))
    const memoId = searched.data.find((result) => result.memo.title === budget.markdown)!.memo.id

    const result = await memory(keys.cy, ["get", memoId, "--json"])

    expect({ exitCode: result.exitCode, stdout: result.stdout, code: JSON.parse(result.stderr).code }).toEqual({
      exitCode: 1,
      stdout: "",
      code: "NOT_FOUND",
    })
  })
})
