import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { StartableSession } from "@threahq/harness-client"
import { hermesInstall, loadHermesConfig } from "./config"
import { createHermesSessions, type HermesSessions } from "./sessions"

const FAST = "provider-a::fast"
const SMART = "provider-b::smart"

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function until(done: () => boolean): Promise<void> {
  while (!done()) await new Promise<void>((resolve) => setTimeout(resolve, 1))
}

function scratchpadOfSession(runtimeSessionId: string): string {
  return runtimeSessionId.replace("sess_", "stream_").replace(/\d+$/, "")
}

function startable(name: string, model?: string): StartableSession {
  return {
    rootStreamId: scratchpadOfSession(`sess_${name}`),
    instanceId: `inst_${name}`,
    runtimeSessionId: `sess_${name}`,
    runtimeKind: "hermes",
    displayName: null,
    model: model ?? null,
  }
}

function fakeThrea() {
  const state = {
    startable: [] as StartableSession[],
    archived: new Set<string>(),
    gone: new Set<string>(),
    messages: [] as Array<{ stream: string; text: string }>,
    links: [] as string[],
    failures: [] as Array<{ runtimeSessionId: string; message: string }>,
    replies: [] as string[],
    starterPresence: [] as Array<Record<string, unknown>>,
  }
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const { pathname } = new URL(request.url)
      const body = request.method === "POST" ? ((await request.json()) as Record<string, any>) : {}
      if (pathname.endsWith("/bot-runtime/sessions/startable")) return Response.json({ data: state.startable })
      if (pathname.endsWith("/bot-runtime/sessions/start-failed")) {
        state.failures.push({ runtimeSessionId: body.runtimeSessionId, message: body.message })
        state.startable = state.startable.filter((entry) => entry.runtimeSessionId !== body.runtimeSessionId)
        return Response.json({ data: {} })
      }
      if (pathname.endsWith("/bot-runtime/presence")) {
        if (body.capabilities?.sessionStarter) state.starterPresence.push(body)
        return Response.json({ data: {} })
      }
      if (pathname.endsWith("/bot-runtime/sessions")) {
        const id = body.runtimeSessionId as string
        const rootStreamId = scratchpadOfSession(id)
        if (state.gone.has(id)) return Response.json({ code: "RUNTIME_SESSION_NOT_FOUND" }, { status: 409 })
        if (state.archived.has(rootStreamId))
          return Response.json({ code: "SCRATCHPAD_ARCHIVED", error: "archived" }, { status: 409 })
        state.links.push(id)
        state.startable = state.startable.filter((entry) => entry.runtimeSessionId !== id)
        return Response.json({
          data: {
            linkId: `link_${id}`,
            rootStreamId,
            activeStreamId: rootStreamId,
            runtimeSessionId: id,
            streamUrlPath: `/w/ws_test/s/${rootStreamId}`,
          },
        })
      }
      if (pathname.endsWith("/bot-invocations/claim")) {
        const stream = scratchpadOfSession(String(body.runtimeSessionId))
        const index = state.messages.findIndex((message) => message.stream === stream)
        if (index === -1) return Response.json({ data: null })
        const [message] = state.messages.splice(index, 1)
        return Response.json({
          data: {
            id: `inv_${stream}`,
            workspaceId: "ws_test",
            rootStreamId: stream,
            activeStreamId: stream,
            sourceMessageId: `msg_${stream}`,
            sourceRevision: 1,
            responseStreamId: stream,
            actor: { type: "bot", id: "bot_test", slug: "helper" },
            trigger: message!.text.startsWith("/") ? "session-control" : "active-scratchpad",
            requiredCapability: "active-scratchpad",
            promptMarkdown: message!.text,
            authorUserId: "user_test",
            mentionedActorSlugs: [],
            claimToken: "claim",
            claimExpiresAt: new Date(Date.now() + 60_000).toISOString(),
            runtimeSessionId: body.runtimeSessionId,
            metadata: {},
          },
        })
      }
      const invocation = pathname.match(/\/bot-invocations\/inv_(.+)\/(.+)$/)
      if (invocation) {
        if (invocation[2] === "complete") state.replies.push(invocation[1]!)
        return Response.json({ data: {} })
      }
      const stream = pathname.match(/\/streams\/([^/]+)$/)
      if (stream) {
        const archivedAt = state.archived.has(stream[1]!) ? "2026-01-01T00:00:00.000Z" : null
        return Response.json({ data: { archivedAt, e2eEnabled: false } })
      }
      return Response.json({ error: "not faked" }, { status: 404 })
    },
  })
  cleanups.push(() => server.stop(true))
  return { state, url: `http://127.0.0.1:${server.port}` }
}

function fakeHermes() {
  const locks: Array<{ conversation: string; model: string }> = []
  const runs: Array<{ conversation: string; input: string }> = []
  const state = { down: false }
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const { pathname } = new URL(String(input))
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {}
    if (state.down) throw new Error("connection refused")
    if (pathname === "/api/model/options") {
      return Response.json({
        provider: "provider-a",
        model: "fast",
        providers: [
          { slug: "provider-a", models: ["fast"] },
          { slug: "provider-b", models: ["smart"] },
        ],
      })
    }
    const lock = pathname.match(/^\/api\/sessions\/(.+)\/model$/)
    if (lock) {
      locks.push({ conversation: lock[1]!, model: `${body.provider}::${body.model}` })
      return Response.json({ session_id: lock[1], runtime: body })
    }
    if (pathname === "/v1/runs") {
      runs.push({ conversation: body.session_id!, input: body.input! })
      return Response.json({ run_id: `run_${runs.length}` })
    }
    if (pathname.endsWith("/events")) {
      return new Response(`data: ${JSON.stringify({ event: "run.completed", run_id: "run", output: "done" })}\n\n`)
    }
    return Response.json({})
  }
  return { locks, runs, state, fetch }
}

function setup() {
  const home = mkdtempSync(join(tmpdir(), "hermes-sessions-"))
  cleanups.push(() => rmSync(home, { recursive: true, force: true }))
  const threa = fakeThrea()
  const hermes = fakeHermes()
  const install = hermesInstall({ homeDir: home })
  const loaded = loadHermesConfig({
    env: {
      THREA_WORKSPACE_ID: "ws_test",
      THREA_API_KEY: "threa_bk_test",
      THREA_BASE_URL: threa.url,
      THREA_INSTANCE_ID: "inst_main",
      THREA_RUNTIME_SESSION_ID: "sess_main",
      THREA_POLL_MS: "1000",
      THREA_E2E_KEY_STORE: "file",
      THREA_E2E_KEY_DIR: join(home, "keys"),
      THREA_BIK_PATH: join(home, "bik.json"),
      HERMES_API_KEY: "hermes",
    },
    cwd: home,
    hostname: "box",
    install,
  })
  if ("error" in loaded) throw new Error(loaded.error)
  const { config } = loaded
  const logs: string[] = []
  const recorded = () => (existsSync(install.sessionsDir) ? readdirSync(install.sessionsDir).sort() : [])
  const run = async (): Promise<HermesSessions> => {
    const sessions = createHermesSessions(config, {
      fetch: hermes.fetch,
      archiveGraceMs: 20,
      log: (line) => logs.push(line),
    })
    cleanups.push(() => sessions.shutdown())
    await sessions.start()
    return sessions
  }
  return { threa: threa.state, hermes, logs, recorded, run }
}

describe("sessions Threa starts for new scratchpads", () => {
  test("should offer to start sessions with the gateway's models and the one it uses by default", async () => {
    const { threa, run } = setup()

    await run()

    const { e2eKeys: _minted, ...offer } = threa.starterPresence.at(-1)!
    expect(offer).toEqual({
      runtimeKind: "hermes",
      instanceId: "inst_main-starter",
      status: "available",
      acceptingInvocations: false,
      capabilities: {
        supervisorHeld: true,
        sessionStarter: true,
        sessionControlCommands: ["model"],
        startModel: FAST,
        modelSuggestions: [
          { value: FAST, label: "fast", description: "provider-a", provider: "provider-a" },
          { value: SMART, label: "smart", description: "provider-b", provider: "provider-b" },
        ],
      },
    })
  })

  test("should answer each scratchpad's first message in its own conversation, on the picked model where there is one", async () => {
    const { threa, hermes, run, recorded } = setup()
    threa.startable = [startable("a", SMART), startable("b")]
    threa.messages = [
      { stream: "stream_a", text: "first in a" },
      { stream: "stream_b", text: "first in b" },
    ]

    await run()
    await until(() => threa.replies.length === 2)

    expect({
      runs: hermes.runs.map(({ conversation, input }) => ({ conversation, asked: input.includes(`first in`) })),
      locks: hermes.locks,
      recorded: recorded(),
      failures: threa.failures,
    }).toEqual({
      runs: [
        { conversation: "stream_a", asked: true },
        { conversation: "stream_b", asked: true },
      ],
      locks: [{ conversation: "stream_a", model: SMART }],
      recorded: ["sess_a", "sess_b"],
      failures: [],
    })
  })

  test("should report a picked model the gateway no longer offers instead of starting on another", async () => {
    const { threa, hermes, run, recorded } = setup()
    threa.startable = [startable("a", "provider-b::smar")]

    await run()
    await until(() => recorded().length === 0)

    expect({ failures: threa.failures, links: threa.links, locks: hermes.locks }).toEqual({
      failures: [
        {
          runtimeSessionId: "sess_a",
          message: "Starting the session failed: Hermes does not offer the picked model provider-b::smar.",
        },
      ],
      links: [],
      locks: [],
    })
  })

  test("should offer to start sessions while the gateway is still coming up, and add its models once it is", async () => {
    const { threa, hermes, run } = setup()
    hermes.state.down = true

    await run()
    const whileDown = threa.starterPresence.map(({ status }) => status)
    hermes.state.down = false
    const offersModels = ({ capabilities }: Record<string, any>) => capabilities.modelSuggestions?.length === 2
    await until(() => threa.starterPresence.some(offersModels))

    expect(whileDown).toEqual(["available"])
  }, 15_000)

  test("should stay on the conversation /clear started when the agent is picked again in the same scratchpad", async () => {
    const { threa, hermes, run, recorded } = setup()
    threa.startable = [startable("a")]
    threa.messages = [{ stream: "stream_a", text: "/clear" }]
    const first = await run()
    await until(() => threa.replies.length === 1)
    await first.shutdown()
    threa.gone.add("sess_a")
    threa.startable = [startable("a2")]
    threa.messages = [{ stream: "stream_a", text: "after" }]

    await run()
    await until(() => threa.replies.length === 2 && !recorded().includes("sess_a"))

    expect(hermes.runs.map(({ conversation }) => conversation)).toEqual(["stream_a.1"])
  })

  test("should resume its sessions after a restart", async () => {
    const { threa, run } = setup()
    threa.startable = [startable("a")]
    await (await run()).shutdown()

    await run()

    expect(threa.links).toEqual(["sess_a", "sess_a"])
  })

  test("should let an archived scratchpad's session go, and open it again once restored", async () => {
    const { threa, run, recorded } = setup()
    threa.startable = [startable("a")]
    const first = await run()
    await first.shutdown()
    threa.archived.add("stream_a")
    const sessions = await run()
    const whileArchived = { links: [...threa.links], recorded: recorded() }

    threa.archived.clear()
    await sessions.nudge("sess_a")

    expect({ whileArchived, links: threa.links }).toEqual({
      whileArchived: { links: ["sess_a"], recorded: ["sess_a"] },
      links: ["sess_a", "sess_a"],
    })
  })

  test("should close a session whose scratchpad is archived while it runs, and open it again once restored", async () => {
    const { threa, run, recorded, logs } = setup()
    threa.startable = [startable("a")]
    const sessions = await run()
    threa.archived.add("stream_a")
    await until(() => logs.some((line) => line.includes("sess_a waits for it to be restored")))
    threa.archived.clear()

    await sessions.nudge("sess_a")

    expect({ links: threa.links, recorded: recorded() }).toEqual({ links: ["sess_a", "sess_a"], recorded: ["sess_a"] })
  })

  test("should remove a session once Threa no longer has its link", async () => {
    const { threa, run, recorded } = setup()
    threa.startable = [startable("a")]
    await (await run()).shutdown()
    threa.gone.add("sess_a")

    await run()
    await until(() => recorded().length === 0)

    expect(threa.failures).toEqual([])
  })

  test("should start a session a message names before the next check, and leave the main connector's own alone", async () => {
    const { threa, run } = setup()
    const sessions = await run()
    threa.startable = [startable("a")]

    await sessions.nudge("sess_main")
    const afterMain = [...threa.links]
    await sessions.nudge("sess_a")

    expect({ afterMain, links: threa.links }).toEqual({ afterMain: [], links: ["sess_a"] })
  })
})
