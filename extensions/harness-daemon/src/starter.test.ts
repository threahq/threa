import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { runtimeKeyring } from "@threahq/bot-runtime-client"
import type {
  BotInvocationAvailablePayload,
  ModelSuggestion,
  SessionStarterClient,
  StartableSession,
  StarterClock,
} from "@threahq/harness-client"
import { parseSpawn } from "./cli"
import { spawnAgent } from "./commands"
import type { LocalTmuxPane, ManagedAgentPane } from "./discovery"
import { readInventory, readInventoryReadonly, upsertAgent } from "./inventory"
import { acquireProcessLock, resumeActiveLockPath } from "./lock"
import * as shell from "./shell"
import * as spawners from "./spawners"
import {
  createHarnessStarter,
  createHarnessStarters,
  defaultHarnessStarterDeps,
  routeInvocation,
  scratchRoot,
  startedSessionName,
  startLogPath,
  starterInstanceId,
  type HarnessStarterDeps,
  type StarterRuntime,
} from "./starter"
import { sessionStarterClient } from "./threa-http"
import type { RuntimeKind, SpawnResult } from "./types"
import { createVanishedPaneSweep } from "./vanished"

const ENV = ["THREA_HARNESSD_INVENTORY", "THREA_HARNESSD_SCRATCH_ROOT", "THREA_HARNESSD_ENTRYPOINT"] as const
let root: string
let saved: Array<string | undefined>

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harnessd-starter-"))
  saved = ENV.map((name) => process.env[name])
  process.env.THREA_HARNESSD_INVENTORY = join(root, "harnessd", "inventory.sqlite")
  process.env.THREA_HARNESSD_SCRATCH_ROOT = join(root, "scratch")
  process.env.THREA_HARNESSD_ENTRYPOINT = "/opt/harnessd/src/index.ts"
})

afterEach(() => {
  ENV.forEach((name, index) => {
    const value = saved[index]
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  })
  rmSync(root, { recursive: true, force: true })
})

const T0 = Date.parse("2026-12-12T09:00:00.000Z")
const TARGET = { baseUrl: "https://threa.test", workspaceId: "ws_1", apiKey: "claude-key" }
const CLAUDE: StarterRuntime = { runtime: "claude", runtimeKind: "claude-code-channel", target: TARGET }

function startable(overrides: Partial<StartableSession> = {}): StartableSession {
  return {
    rootStreamId: "stream_01KYQ8V2M3N4P5Q6R7S8T9V0WC",
    instanceId: "brsi_01KYQ8V2M3N4P5Q6R7S8T9V0WA",
    runtimeSessionId: "brss_01KYQ8V2M3N4P5Q6R7S8T9V0WB",
    runtimeKind: "claude-code-channel",
    displayName: null,
    ...overrides,
  }
}

function fakeThrea(listed: StartableSession[]) {
  const reports: Array<{ instanceId: string; runtimeSessionId: string; message: string }> = []
  const client: SessionStarterClient = {
    updatePresence: async () => {},
    listStartableSessions: async () => [...listed],
    reportSessionStartFailed: async (body) => {
      reports.push(body)
      listed.splice(
        listed.findIndex((session) => session.runtimeSessionId === body.runtimeSessionId),
        1
      )
    },
  }
  return { client, reports }
}

function harness(listed: StartableSession[], catalogs: Partial<Record<RuntimeKind, ModelSuggestion[]>> = {}) {
  const threa = fakeThrea(listed)
  let now = T0
  const clock: StarterClock = { now: () => now, every: () => () => {} }
  const launches: string[][] = []
  const killed: string[] = []
  const panes = new Map<string, LocalTmuxPane>()
  const logs: string[] = []
  const deps: HarnessStarterDeps = {
    client: () => threa.client,
    launch: (args) => void launches.push(args),
    resolvePane: (agent): ManagedAgentPane => {
      const pane = agent.runtimeSessionId ? panes.get(agent.runtimeSessionId) : undefined
      return pane ? { status: "found", pane } : { status: "missing" }
    },
    capture: (paneId) => `pane ${paneId}: Error: channel could not link`,
    killWindow: (windowId) => void killed.push(windowId),
    models: (runtime) => catalogs[runtime] ?? [],
    sessionKeys: () => undefined,
    log: (message) => void logs.push(message),
    clock,
  }
  return {
    ...threa,
    deps,
    launches,
    killed,
    panes,
    logs,
    advance: (ms: number) => {
      now += ms
    },
    starter: () => createHarnessStarter(CLAUDE, "agents", deps),
  }
}

describe("starters", () => {
  let server: ReturnType<typeof Bun.serve> | undefined
  afterEach(() => {
    server?.stop(true)
    server = undefined
  })

  function threaServer() {
    const requests: Array<{ authorization: string | null; method: string; path: string; body?: unknown }> = []
    server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const url = new URL(request.url)
        const body = request.method === "POST" ? await request.json() : undefined
        requests.push({
          authorization: request.headers.get("authorization"),
          method: request.method,
          path: `${url.pathname}${url.search}`,
          body,
        })
        return Response.json(url.pathname.endsWith("/startable") ? { data: [] } : { data: {} })
      },
    })
    return { requests, baseUrl: `http://127.0.0.1:${server.port}` }
  }

  test("should post presence for each runtime with its own key, kind and stable starter id", async () => {
    const { requests, baseUrl } = threaServer()
    const logs: string[] = []
    const deps = { ...harness([]).deps, client: sessionStarterClient, log: (line: string) => void logs.push(line) }
    const starters = createHarnessStarters(
      { baseUrl, workspaceId: "ws_1", apiKey: "claude-key" },
      { baseUrl, workspaceId: "ws_1", apiKey: "pi-key" },
      "agents",
      deps
    )
    for (const starter of starters) await starter.start()

    const presence = (kind: string) => ({
      runtimeKind: kind,
      instanceId: starterInstanceId(kind),
      status: "available",
      acceptingInvocations: false,
      capabilities: { supervisorHeld: true, sessionStarter: true },
    })
    expect({ requests, logs }).toEqual({
      requests: [
        {
          authorization: "Bearer claude-key",
          method: "POST",
          path: "/api/v1/workspaces/ws_1/bot-runtime/presence",
          body: presence("claude-code-channel"),
        },
        {
          authorization: "Bearer claude-key",
          method: "GET",
          path: `/api/v1/workspaces/ws_1/bot-runtime/sessions/startable?starterInstanceId=${starterInstanceId("claude-code-channel")}`,
          body: undefined,
        },
        {
          authorization: "Bearer pi-key",
          method: "POST",
          path: "/api/v1/workspaces/ws_1/bot-runtime/presence",
          body: presence("pi-local"),
        },
        {
          authorization: "Bearer pi-key",
          method: "GET",
          path: `/api/v1/workspaces/ws_1/bot-runtime/sessions/startable?starterInstanceId=${starterInstanceId("pi-local")}`,
          body: undefined,
        },
      ],
      logs: [],
    })
    expect(new Set([starterInstanceId("claude-code-channel"), starterInstanceId("pi-local")]).size).toBe(2)
    expect(starterInstanceId("pi-local", "host-a")).toBe(starterInstanceId("pi-local", "host-a"))
  })

  test("should advertise the runtime's model catalog with its presence, without the runtime's own default", async () => {
    const piModels = [{ value: "provider/model-a" }, { value: "provider/model-b", label: "Model B" }]
    const run = harness([], { claude: [{ value: "default" }, { value: "opus", label: "Opus" }], pi: piModels })
    const presence: Array<Record<string, unknown>> = []
    const client = { ...run.client, updatePresence: async (body: Record<string, unknown>) => void presence.push(body) }
    const deps = { ...run.deps, client: () => client }
    await createHarnessStarter(CLAUDE, "agents", deps).start()
    await createHarnessStarter({ runtime: "pi", runtimeKind: "pi-local", target: TARGET }, "agents", deps).start()

    expect(presence.map((body) => body.capabilities)).toEqual([
      {
        supervisorHeld: true,
        sessionStarter: true,
        modelSuggestions: [{ value: "opus", label: "Opus" }],
        sessionControlCommands: ["model", "thinking"],
        thinkingLevels: ["low", "medium", "high", "xhigh", "max"],
      },
      {
        supervisorHeld: true,
        sessionStarter: true,
        modelSuggestions: piModels,
        sessionControlCommands: ["model", "thinking"],
        thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh"],
      },
    ])
  })

  test("should post the key Claude Code sessions load as e2eKeys with each available heartbeat", async () => {
    const keyConfig = { keyStore: "file", keyDir: join(root, "e2e-keys"), bikPath: join(root, "bik.json") }
    const settings = (instanceId: string) =>
      spawners.claudeSessionKeySettings(keyConfig, { instanceId, apiKey: TARGET.apiKey }, "linux", {})
    const run = harness([])
    const presence: Array<Record<string, unknown>> = []
    const client = { ...run.client, updatePresence: async (body: Record<string, unknown>) => void presence.push(body) }
    const starter = createHarnessStarter(CLAUDE, "agents", {
      ...run.deps,
      client: () => client,
      sessionKeys: () => settings(starterInstanceId("claude-code-channel")),
    })

    await starter.start()
    await starter.stop()
    const [sessionKey] = await runtimeKeyring(settings(startable().instanceId)!).ensure()

    expect(presence.map(({ status, e2eKeys }) => ({ status, e2eKeys }))).toEqual([
      { status: "available", e2eKeys: [{ keyId: sessionKey!.keyId, publicKey: sessionKey!.publicKey }] },
      { status: "offline", e2eKeys: undefined },
    ])
  })

  test("should resolve no key for Pi's starter, since Pi resolves its own", () => {
    const pi: StarterRuntime = { runtime: "pi", runtimeKind: "pi-local", target: TARGET }

    expect(defaultHarnessStarterDeps().sessionKeys(pi)).toBeUndefined()
  })

  test("should offer only Claude Code, and say so once, when both runtimes share one key", () => {
    const logs: string[] = []
    const config = { baseUrl: "https://threa.test", workspaceId: "ws_1", apiKey: "shared-key" }
    const starters = createHarnessStarters(config, config, "agents", {
      ...harness([]).deps,
      log: (line) => void logs.push(line),
    })

    expect({ starters: starters.length, logs }).toEqual({
      starters: 1,
      logs: ["harnessd: Claude Code and Pi share one Threa bot key; only Claude Code is offered to start sessions"],
    })
  })
})

describe("starting a listed session", () => {
  test("should record the session, then launch one linked spawn into a new scratch folder, once", async () => {
    const session = startable({ displayName: "Plan the offsite" })
    const run = harness([session])
    await run.starter().check()
    await run.starter().check()
    const afterRestart = run.starter()
    await afterRestart.check()

    const folder = join(scratchRoot(), "plan-the-offsite-r7s8t9v0wb")
    const linked = {
      instanceId: session.instanceId,
      runtimeSessionId: session.runtimeSessionId,
      rootStreamId: session.rootStreamId,
    }
    const rows = readInventory()
    expect({
      launches: run.launches,
      child: parseSpawn(run.launches[0]!.slice(2)),
      rows: rows.map(({ name, runtime, status, worktree, instanceId, runtimeSessionId, scratchpadUrl, createdAt }) => ({
        name,
        runtime,
        status,
        worktree,
        instanceId,
        runtimeSessionId,
        scratchpadUrl,
        createdAt,
      })),
      folder: existsSync(folder),
    }).toEqual({
      launches: [
        [
          "/opt/harnessd/src/index.ts",
          "spawn",
          "claude",
          "--name",
          "plan-the-offsite-r7s8t9v0wb",
          "--cwd",
          folder,
          "--tmux",
          "agents",
          "--instance-id",
          session.instanceId,
          "--runtime-session-id",
          session.runtimeSessionId,
          "--root-stream-id",
          session.rootStreamId,
        ],
      ],
      child: {
        runtime: "claude",
        name: "plan-the-offsite-r7s8t9v0wb",
        cwd: folder,
        tmux: "agents",
        linked,
        skipSetup: false,
        noRemote: false,
        noRegister: false,
        noAutoAccept: false,
        noYolo: false,
      },
      rows: [
        {
          name: "plan-the-offsite-r7s8t9v0wb",
          runtime: "claude",
          status: "starting",
          worktree: folder,
          instanceId: session.instanceId,
          runtimeSessionId: session.runtimeSessionId,
          scratchpadUrl: undefined,
          createdAt: new Date(T0).toISOString(),
        },
      ],
      folder: true,
    })
  })

  test("should launch a session with its picked model through --model, and one without a pick with none", async () => {
    const run = harness(
      [startable({ model: "opus" }), startable({ runtimeSessionId: "brss_01KYQ8V2M3N4P5Q6R7S8T9V0WE", model: null })],
      { claude: [{ value: "opus" }] }
    )
    const pi = harness(
      [
        startable({
          runtimeSessionId: "brss_01KYQ8V2M3N4P5Q6R7S8T9V0WF",
          runtimeKind: "pi-local",
          model: "provider/model-a",
        }),
      ],
      { pi: [{ value: "provider/model-a" }] }
    )
    await run.starter().check()
    await createHarnessStarter({ runtime: "pi", runtimeKind: "pi-local", target: TARGET }, "agents", pi.deps).check()

    const models = [...run.launches, ...pi.launches].map((args) => parseSpawn(args.slice(2)).model)
    const rowModels = readInventory().map((row) => parseSpawn(row.command.slice(2)).model)
    expect({ models, rowModels: rowModels.sort() }).toEqual({
      models: ["opus", undefined, "provider/model-a"],
      rowModels: ["opus", "provider/model-a", undefined],
    })
  })

  test("should report a picked model shaped like an option as a failed start, launching and recording nothing", async () => {
    const session = startable({ model: "--no-remote" })
    const run = harness([session], { claude: [{ value: "--no-remote" }] })
    await run.starter().check()

    expect({ reports: run.reports, launches: run.launches, rows: readInventory() }).toEqual({
      reports: [
        {
          instanceId: session.instanceId,
          runtimeSessionId: session.runtimeSessionId,
          message: "Starting the session failed: --model must name a model, not an option: --no-remote",
        },
      ],
      launches: [],
      rows: [],
    })
  })

  test("should report a picked model the runtime no longer lists as a failed start, launching and recording nothing", async () => {
    const session = startable({ runtimeKind: "pi-local", model: "provider/model-gone" })
    const run = harness([session], { pi: [{ value: "provider/model-a" }] })
    await createHarnessStarter({ runtime: "pi", runtimeKind: "pi-local", target: TARGET }, "agents", run.deps).check()

    expect({ reports: run.reports, launches: run.launches, rows: readInventory() }).toEqual({
      reports: [
        {
          instanceId: session.instanceId,
          runtimeSessionId: session.runtimeSessionId,
          message: 'Starting the session failed: Pi does not offer the model "provider/model-gone"',
        },
      ],
      launches: [],
      rows: [],
    })
  })

  test("should name a session whose scratchpad has no title after its runtime", async () => {
    const run = harness([startable()])
    await run.starter().check()

    expect(run.launches[0]?.slice(3, 5)).toEqual(["--name", "scratch-claude-r7s8t9v0wb"])
  })

  test("should make a folder name safe for tmux and the shell from any title", () => {
    const named = (displayName: string) => startedSessionName(startable({ displayName }), "pi")

    expect([named(`--"Q3" plan / ops's`), named("日本語のメモ"), named("   ")]).toEqual([
      "q3-plan-opss-r7s8t9v0wb",
      "scratch-pi-r7s8t9v0wb",
      "scratch-pi-r7s8t9v0wb",
    ])
  })

  test("should let the spawn child complete the row the watcher recorded instead of adding one", async () => {
    const session = startable()
    const run = harness([session])
    await run.starter().check()
    const [recorded] = readInventory()
    const options = parseSpawn(run.launches[0]!.slice(2))
    const result: SpawnResult = {
      worktree: options.cwd!,
      branch: "scratch-claude-r7s8t9v0wb",
      tmuxSession: "agents",
      tmuxWindow: options.name,
      tmuxWindowId: "@9",
      tmuxPaneId: "%9",
      scratchpadUrl: `https://threa.test/w/ws_1/s/${session.rootStreamId}`,
      instanceId: session.instanceId,
      runtimeSessionId: session.runtimeSessionId,
      output: "",
    }
    spyOn(spawners, "spawnerFor").mockReturnValue({ spawn: async () => result } as never)
    spyOn(process.stdout, "write").mockReturnValue(true)
    spyOn(console, "log").mockImplementation(() => {})
    try {
      await spawnAgent(options)
    } finally {
      mock.restore()
    }

    const rows = readInventory()
    expect(
      rows.map(({ id, createdAt, status, runtimeSessionId, scratchpadUrl }) => ({
        id,
        createdAt,
        status,
        runtimeSessionId,
        scratchpadUrl,
      }))
    ).toEqual([
      {
        id: recorded!.id,
        createdAt: recorded!.createdAt,
        status: "online",
        runtimeSessionId: session.runtimeSessionId,
        scratchpadUrl: result.scratchpadUrl,
      },
    ])
  })

  async function childAfterGiveUp(givenUpWhen: "before launch" | "while launching") {
    const session = startable()
    const run = harness([session])
    await run.starter().check()
    const [recorded] = readInventory()
    const giveUp = () => upsertAgent({ ...readInventory()[0]!, status: "stopped" })
    if (givenUpWhen === "before launch") giveUp()
    const options = parseSpawn(run.launches[0]!.slice(2))
    const spawned: string[] = []
    const tmux: string[][] = []
    spyOn(spawners, "spawnerFor").mockReturnValue({
      spawn: async () => {
        spawned.push(options.name)
        if (givenUpWhen === "while launching") giveUp()
        return {
          worktree: options.cwd!,
          branch: options.name,
          tmuxSession: "agents",
          tmuxWindow: options.name,
          tmuxWindowId: "@9",
          tmuxPaneId: "%9",
          scratchpadUrl: `https://threa.test/w/ws_1/s/${session.rootStreamId}`,
          instanceId: session.instanceId,
          runtimeSessionId: session.runtimeSessionId,
          output: "",
        } satisfies SpawnResult
      },
    } as never)
    spyOn(shell, "output").mockImplementation((command) => {
      tmux.push(command)
      return { stdout: "", stderr: "", exitCode: 0 }
    })
    spyOn(console, "log").mockImplementation(() => {})
    let outcome: string
    try {
      outcome = await spawnAgent(options).then(
        () => "completed",
        (error: Error) => error.message
      )
    } finally {
      mock.restore()
    }
    const rows = readInventory()
    return {
      outcome,
      spawned: spawned.length,
      tmux,
      rows: rows.map(({ id, status, scratchpadUrl }) => ({ id, status, scratchpadUrl })),
      recordedId: recorded!.id,
    }
  }

  test("should not launch a session the watcher gave up before the child ran", async () => {
    const result = await childAfterGiveUp("before launch")

    expect({ spawned: result.spawned, tmux: result.tmux, rows: result.rows }).toEqual({
      spawned: 0,
      tmux: [],
      rows: [{ id: result.recordedId, status: "stopped", scratchpadUrl: undefined }],
    })
    expect(result.outcome).toContain("gave up")
  })

  test("should kill its own window and leave the row stopped when the watcher gave up during the launch", async () => {
    const result = await childAfterGiveUp("while launching")

    expect({ spawned: result.spawned, tmux: result.tmux, rows: result.rows }).toEqual({
      spawned: 1,
      tmux: [["tmux", "kill-window", "-t", "@9"]],
      rows: [{ id: result.recordedId, status: "stopped", scratchpadUrl: undefined }],
    })
    expect(result.outcome).toContain("gave up")
  })

  test("should start a listed session while a revival holds the resume lock", async () => {
    const run = harness([startable()])
    const release = await acquireProcessLock(resumeActiveLockPath())
    try {
      await run.starter().check()
    } finally {
      release()
    }

    expect(run.launches).toHaveLength(1)
  })
})

describe("a session that does not come up", () => {
  test("should report it once with the pane output, kill its window, stop its row and keep its folder", async () => {
    const session = startable()
    const run = harness([session])
    const starter = run.starter()
    await starter.check()
    const [recorded] = readInventory()
    upsertAgent({
      ...recorded!,
      status: "online",
      scratchpadUrl: `https://threa.test/w/ws_1/s/${session.rootStreamId}`,
    })
    const pane: LocalTmuxPane = {
      sessionName: "agents",
      windowName: recorded!.name,
      windowId: "@9",
      paneId: "%9",
      panePid: 4242,
      cwd: recorded!.worktree!,
      startCommand: "claude",
    }
    run.panes.set(session.runtimeSessionId, pane)
    const vanished = createVanishedPaneSweep({
      inventory: readInventoryReadonly,
      panes: (agents) => new Map(agents.map((agent) => [agent.id, run.deps.resolvePane(agent)])),
    })
    expect(vanished.next().live.map(({ agent }) => agent.id)).toEqual([recorded!.id])

    run.advance(60_000)
    await starter.check()
    expect(run.reports).toEqual([])
    run.advance(60_000)
    await starter.check()
    run.panes.delete(session.runtimeSessionId)
    run.advance(60_000)
    await starter.check()

    expect({
      reports: run.reports,
      killed: run.killed,
      status: readInventory().map((row) => row.status),
      vanished: vanished.next().vanished,
      folder: existsSync(recorded!.worktree!),
      launches: run.launches.length,
    }).toEqual({
      reports: [
        {
          instanceId: session.instanceId,
          runtimeSessionId: session.runtimeSessionId,
          message: "The session did not come up within 2 minutes.\n\n```\npane %9: Error: channel could not link\n```",
        },
      ],
      killed: ["@9"],
      status: ["stopped"],
      vanished: [],
      folder: true,
      launches: 1,
    })
  })

  test("should report a blocked start as soon as its process exits, with the pane and the reason", async () => {
    const session = startable()
    const run = harness([session])
    let exitWithError = () => {}
    run.deps.launch = (_args, _logPath, onFailure) => {
      exitWithError = onFailure
    }
    const starter = run.starter()
    await starter.check()
    const [recorded] = readInventory()
    upsertAgent({ ...recorded!, status: "error", lastOutput: "Claude Code is waiting at a prompt" })
    run.panes.set(session.runtimeSessionId, {
      sessionName: "agents",
      windowName: recorded!.name,
      windowId: "@9",
      paneId: "%9",
      panePid: 4242,
      cwd: recorded!.worktree!,
      startCommand: "claude",
    })
    exitWithError()
    await starter.check()

    expect({
      messages: run.reports.map((report) => report.message),
      killed: run.killed,
      status: readInventory().map((row) => row.status),
    }).toEqual({
      messages: [
        "The session failed to start.\n\n```\npane %9: Error: channel could not link\n\nClaude Code is waiting at a prompt\n```",
      ],
      killed: ["@9"],
      status: ["stopped"],
    })
  })

  test("should report a start whose process died before recording why, with the tail of the spawn log", async () => {
    const run = harness([startable()])
    run.deps.launch = (_args, logPath, onFailure) => {
      mkdirSync(dirname(logPath), { recursive: true })
      writeFileSync(logPath, "error: unknown option\n")
      setTimeout(onFailure, 0)
    }
    const starter = run.starter()
    await starter.check()
    await Bun.sleep(1)
    await starter.check()

    expect(run.reports.map((report) => report.message)).toEqual([
      "The session failed to start.\n\n```\nerror: unknown option\n```",
    ])
  })

  test("should report a start that failed outright once, with the tail of the spawn log", async () => {
    const session = startable()
    const run = harness([session])
    run.deps.launch = (_args, logPath) => {
      mkdirSync(dirname(logPath), { recursive: true })
      writeFileSync(logPath, "harnessd: tmux session 'agents' not found\n")
      throw new Error("spawn exited")
    }
    const starter = run.starter()
    await starter.check()
    await starter.check()

    expect({
      reports: run.reports,
      killed: run.killed,
      status: readInventory().map((row) => row.status),
      folder: existsSync(readInventory()[0]!.worktree!),
      log: existsSync(startLogPath(session.runtimeSessionId)),
    }).toEqual({
      reports: [
        {
          instanceId: session.instanceId,
          runtimeSessionId: session.runtimeSessionId,
          message: "Starting the session failed: spawn exited\n\n```\nharnessd: tmux session 'agents' not found\n```",
        },
      ],
      killed: [],
      status: ["stopped"],
      folder: true,
      log: true,
    })
  })
})

describe("routeInvocation", () => {
  const payload = (runtimeSessionId: string): BotInvocationAvailablePayload => ({
    botId: "bot_1",
    invocationId: "binv_1",
    runtimeSessionId,
  })

  test("should list sessions to start for an unknown session and wake a known one as before", async () => {
    const calls: string[] = []
    const route = routeInvocation({
      isKnown: (runtimeSessionId) => runtimeSessionId === "ccs-suspended",
      wake: async (event) => void calls.push(`wake ${event.runtimeSessionId}`),
      listStartable: async () => void calls.push("list"),
    })
    await route(payload("brss_01KYQ8V2M3N4P5Q6R7S8T9V0WB"))
    await route(payload("ccs-suspended"))

    expect(calls).toEqual(["list", "wake ccs-suspended"])
  })
})
