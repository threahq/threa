import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { BotTraits, WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import {
  TestClient,
  createBot,
  createBotKey,
  createWorkspace,
  dispatchCommand,
  listEvents,
  listStreams,
  loginAs,
  sendMessage,
} from "../client"

setDefaultTimeout(300_000)

const repoRoot = resolve(import.meta.dir, "../../../..")
const packages = ["bot-runtime-client", "remote-session", "threa-bot"] as const
const PACKAGE_NAMES: Record<(typeof packages)[number], string> = {
  "bot-runtime-client": "@threahq/bot-runtime-client",
  "remote-session": "@threahq/remote-session",
  "threa-bot": "@threahq/bot",
}
const testRunId = Math.random().toString(36).substring(7)
const ECHO_DELAY_MS = 4_000

let consumerDir: string
let connector: ChildProcess | undefined
let connectorLog = ""
let edge: ReturnType<typeof Bun.serve> | undefined

function serveEdge(backendUrl: string) {
  return Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (request.method === "GET" && /^\/api\/workspaces\/[^/]+\/config$/.test(url.pathname)) {
        return Response.json({ wsUrl: backendUrl })
      }
      const headers = new Headers(request.headers)
      headers.set("accept-encoding", "identity")
      return fetch(`${backendUrl}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        body: request.body,
        redirect: "manual",
      })
    },
  })
}

function run(cmd: string, args: string[], cwd: string): void {
  const result = spawnSync(cmd, args, { cwd, encoding: "utf8" })
  if (result.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} in ${cwd} failed:\n${result.stdout}\n${result.stderr}`)
  }
}

async function waitFor<T>(what: string, probe: () => Promise<T | undefined>, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await probe()
    if (value !== undefined) return value
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`timed out waiting for ${what}\nconnector log:\n${connectorLog}`)
}

function whenSummary(client: TestClient, workspaceId: string, streamId: string, summary: string): Promise<true> {
  return waitFor(`the "${summary}" command summary`, async () => {
    const events = await listEvents(client, workspaceId, streamId, ["command_completed"])
    return events.some((event) => (event.payload as { summary?: string }).summary === summary) || undefined
  })
}

beforeAll(() => {
  for (const name of packages) {
    const dir = join(repoRoot, "extensions", name)
    for (const stale of readdirSync(dir).filter((file) => file.endsWith(".tgz"))) rmSync(join(dir, stale))
    run("bun", ["run", "pack"], dir)
  }
  consumerDir = mkdtempSync(join(tmpdir(), "threa-sdk-consumer-"))
  const dependencies: Record<string, string> = {}
  for (const name of packages) {
    const dir = join(repoRoot, "extensions", name)
    const tarball = readdirSync(dir).find((file) => file.endsWith(".tgz"))
    if (!tarball) throw new Error(`no tarball packed for ${name}`)
    cpSync(join(dir, tarball), join(consumerDir, tarball))
    dependencies[PACKAGE_NAMES[name]] = `file:./${tarball}`
  }
  writeFileSync(
    join(consumerDir, "package.json"),
    JSON.stringify(
      {
        name: "threa-sdk-consumer",
        private: true,
        type: "module",
        dependencies,
        devDependencies: { typescript: "^5.9", "@types/node": "^24" },
      },
      null,
      2
    )
  )
  run("npm", ["install", "--no-audit", "--no-fund", "--silent"], consumerDir)
  for (const example of ["echo-connector.ts", "mention-bot.ts"]) {
    cpSync(join(consumerDir, "node_modules/@threahq/remote-session/examples", example), join(consumerDir, example))
  }
})

afterAll(async () => {
  edge?.stop(true)
  if (connector && connector.exitCode === null) {
    connector.kill("SIGTERM")
    await new Promise((resolve) => connector!.once("exit", resolve))
  }
  if (consumerDir) rmSync(consumerDir, { recursive: true, force: true })
})

describe("published bot-runtime packages", () => {
  test("the shipped declarations resolve for a Node consumer", () => {
    writeFileSync(
      join(consumerDir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          module: "node16",
          moduleResolution: "node16",
          target: "ES2022",
          lib: ["ES2022"],
          types: ["node"],
          allowImportingTsExtensions: true,
        },
        files: ["echo-connector.ts", "mention-bot.ts", "probe.ts"],
      })
    )
    writeFileSync(
      join(consumerDir, "probe.ts"),
      [
        'import type { BotRuntimeHello } from "@threahq/bot-runtime-client"',
        'import type { ClaimedInvocation, RemoteSessionDelegate } from "@threahq/remote-session"',
        "export const delegate: RemoteSessionDelegate = { deliverTurn: async (turn) => void (turn.invocationId satisfies string) }",
        'export const hello: BotRuntimeHello = { instanceId: "x", runtimeKind: "custom", supportedCapabilities: ["mentionable"] }',
        "export const claimed: ClaimedInvocation | null = null",
        "// @ts-expect-error a status outside the runtime statuses is rejected",
        'export const rejected: BotRuntimeHello = { ...hello, status: "nope" }',
        "",
      ].join("\n")
    )
    run(join(consumerDir, "node_modules/.bin/tsc"), ["-p", "tsconfig.json"], consumerDir)
  })

  test("the echo connector links a scratchpad and serves a turn, a mid-turn message, and a /stop", async () => {
    const client = new TestClient()
    await loginAs(client, `sdk-consumer-${testRunId}@test.com`, "SDK Consumer")
    const workspace = await createWorkspace(client, `SDK Consumer WS ${testRunId}`)
    const bot = await createBot(client, workspace.id, {
      type: "personal",
      name: `Echo ${testRunId}`,
      slug: `echo-${testRunId}`,
      traits: [BotTraits.ACTIVE_SCRATCHPAD, BotTraits.MENTIONABLE],
    })
    const apiKey = await createBotKey(client, workspace.id, bot.id, [
      WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE,
      WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE,
      WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE,
      WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ,
      WORKSPACE_PERMISSION_SCOPES.STREAMS_READ,
      WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_READ,
    ])

    edge = serveEdge(process.env.TEST_BASE_URL!)
    connector = spawn(process.execPath, ["echo-connector.ts"], {
      cwd: consumerDir,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("THREA_"))),
        THREA_BASE_URL: edge.url.origin,
        THREA_WORKSPACE_ID: workspace.id,
        THREA_API_KEY: apiKey,
        THREA_RUNTIME_KIND: "custom",
        THREA_BIK_PATH: join(consumerDir, "bik.json"),
        ECHO_DELAY_MS: String(ECHO_DELAY_MS),
      },
      stdio: ["ignore", "pipe", "pipe"],
    })
    connector.stdout!.on("data", (chunk) => (connectorLog += chunk))
    connector.stderr!.on("data", (chunk) => (connectorLog += chunk))

    const streamId = await waitFor("the linked scratchpad", async () => connectorLog.match(/\/s\/(stream_\w+)/)?.[1])
    const scratchpad = await waitFor("the scratchpad in the owner's list", async () =>
      (await listStreams(client, workspace.id)).find((stream) => stream.id === streamId)
    )
    expect(scratchpad.displayName).toBe(`Echo - ${basename(consumerDir)}`)

    interface Posted {
      contentMarkdown?: string
      metadata?: Record<string, string>
    }
    const posted = async (): Promise<Posted[]> =>
      (await listEvents(client, workspace.id, streamId)).map((event) => event.payload as Posted)
    const interims = (all: Posted[]) => all.filter((p) => p.metadata?.["remote.interim"] === "true")
    const replies = (all: Posted[]) =>
      all.filter((p) => p.metadata?.["remote.instanceId"] && !p.metadata?.["remote.sessionControl"])
    const whenCount = (what: string, select: (all: Posted[]) => Posted[], times: number) =>
      waitFor(`${times} ${what}`, async () => {
        const all = await posted()
        return select(all).length >= times ? all : undefined
      })

    await sendMessage(client, workspace.id, streamId, "hello there")
    const afterFirst = await whenCount("replies", replies, 1)
    expect(replies(afterFirst)[0]!.contentMarkdown).toStartWith("Echo: hello there")
    expect(interims(afterFirst).map((p) => p.contentMarkdown)).toEqual(["Working on it."])

    await sendMessage(client, workspace.id, streamId, "second")
    await whenCount("interims", interims, 2)
    await sendMessage(client, workspace.id, streamId, "and more")
    const afterSteer = await whenCount("replies", replies, 2)
    const steered = replies(afterSteer)[1]!.contentMarkdown ?? ""
    expect(steered).toStartWith("Echo: second")
    expect(steered).toEndWith("and more")

    await sendMessage(client, workspace.id, streamId, "third")
    await whenCount("interims", interims, 3)
    await dispatchCommand(client, workspace.id, streamId, "/stop")
    await whenSummary(client, workspace.id, streamId, "Stopped the current turn.")
    await new Promise((resolve) => setTimeout(resolve, ECHO_DELAY_MS + 1_000))
    const final = await posted()
    expect(replies(final).map((p) => p.contentMarkdown)).toEqual([
      expect.stringMatching(/^Echo: hello there/),
      expect.stringMatching(/^Echo: second[\s\S]*and more$/),
    ])
    expect(final.some((p) => p.contentMarkdown?.includes("Stopped by /stop."))).toBe(false)

    connector.kill("SIGTERM")
    const exitCode = await new Promise<number | null>((resolve) => connector!.once("exit", resolve))
    expect(exitCode).toBe(0)
    expect(connectorLog).toContain("shutting down (SIGTERM)")
  })

  test("threa-bot run pipes each scratchpad turn through a shell script and honours /stop", async () => {
    const client = new TestClient()
    await loginAs(client, `threa-bot-${testRunId}@test.com`, "threa-bot User")
    const workspace = await createWorkspace(client, `threa-bot WS ${testRunId}`)
    const bot = await createBot(client, workspace.id, {
      type: "personal",
      name: `Shell ${testRunId}`,
      slug: `shell-${testRunId}`,
      traits: [BotTraits.ACTIVE_SCRATCHPAD, BotTraits.MENTIONABLE],
    })
    const apiKey = await createBotKey(client, workspace.id, bot.id, [
      WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE,
      WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE,
      WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE,
      WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ,
      WORKSPACE_PERMISSION_SCOPES.STREAMS_READ,
      WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_READ,
    ])
    writeFileSync(
      join(consumerDir, "agent.sh"),
      `#!/bin/sh\nread -r first\necho "thinking about: $first" >&2\nsleep ${ECHO_DELAY_MS / 1000}\necho "Shell says: $first ($THREA_INVOCATION_ID)"\n`,
      { mode: 0o755 }
    )
    edge ??= serveEdge(process.env.TEST_BASE_URL!)
    connectorLog = ""
    connector = spawn(
      join(consumerDir, "node_modules/.bin/threa-bot"),
      ["run", "--name", "Shell", "--", "./agent.sh"],
      {
        cwd: consumerDir,
        env: {
          ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("THREA_"))),
          THREA_BASE_URL: edge.url.origin,
          THREA_WORKSPACE_ID: workspace.id,
          THREA_API_KEY: apiKey,
          THREA_BIK_PATH: join(consumerDir, "bik-shell.json"),
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    )
    connector.stdout!.on("data", (chunk) => (connectorLog += chunk))
    connector.stderr!.on("data", (chunk) => (connectorLog += chunk))

    const streamId = await waitFor("the CLI's scratchpad", async () => connectorLog.match(/\/s\/(stream_\w+)/)?.[1])
    const scratchpad = await waitFor("the scratchpad in the owner's list", async () =>
      (await listStreams(client, workspace.id)).find((stream) => stream.id === streamId)
    )
    expect(scratchpad.displayName).toBe(`Shell - ${basename(consumerDir)}`)
    interface Posted {
      contentMarkdown?: string
      metadata?: Record<string, string>
    }
    const posted = async (): Promise<Posted[]> =>
      (await listEvents(client, workspace.id, streamId)).map((event) => event.payload as Posted)
    const replies = (all: Posted[]) =>
      all.filter((p) => p.metadata?.["remote.instanceId"] && !p.metadata?.["remote.sessionControl"])

    await sendMessage(client, workspace.id, streamId, "first question")
    const afterFirst = await waitFor("the script's reply", async () => {
      const all = await posted()
      return replies(all).length >= 1 ? all : undefined
    })
    expect(replies(afterFirst)[0]!.contentMarkdown).toMatch(/^Shell says: first question \(binv_\w+\)$/)

    await sendMessage(client, workspace.id, streamId, "second question")
    await waitFor("the second turn to start", async () =>
      connectorLog.includes("thinking about: second") ? true : undefined
    )
    await dispatchCommand(client, workspace.id, streamId, "/stop")
    await whenSummary(client, workspace.id, streamId, "Stopped the current turn.")
    await new Promise((resolve) => setTimeout(resolve, ECHO_DELAY_MS + 1_000))
    const final = await posted()
    expect(replies(final)).toHaveLength(1)
    expect(final.some((p) => p.contentMarkdown?.includes("Stopped by /stop."))).toBe(false)

    connector.kill("SIGTERM")
    const exitCode = await new Promise<number | null>((resolve) => connector!.once("exit", resolve))
    expect(exitCode).toBe(0)
  })
})
