import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import * as os from "node:os"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ClaudeRuntimeSpawner,
  PiRuntimeSpawner,
  claudeLaunchCommand,
  claudeSessionKeySettings,
  e2eKeyStoreEnvironment,
  linkPiRemoteSession,
  mcpConfigDir,
  parkPiSessionFiles,
  claudeLaunchArgs,
  piLaunchArgs,
  prelinkThreadSession,
  requireThreadSessionTarget,
  sessionThreaCredentials,
  stopHookPaths,
  writeChannelMcpConfig,
  RuntimeSpawnError,
} from "./spawners"
import * as claudeBoot from "./claude-boot"
import { parseClaudeLaunch, parsePiLaunch } from "./discovery"
import { profileForWorktree } from "./identity-store"
import * as mintModule from "./mint"
import { CWD_PROFILE, type Profile } from "./profiles"
import * as runtimes from "./runtimes"
import * as shell from "./shell"
import * as tmux from "./tmux"

let root: string
let savedDir: string | undefined
let savedIdentities: string | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harnessd-mcp-"))
  savedDir = process.env.THREA_HARNESSD_MCP_DIR
  process.env.THREA_HARNESSD_MCP_DIR = join(root, "mcp")
  savedIdentities = process.env.THREA_HARNESSD_IDENTITIES_DIR
  process.env.THREA_HARNESSD_IDENTITIES_DIR = join(root, "identities")
})

afterEach(() => {
  if (savedDir === undefined) delete process.env.THREA_HARNESSD_MCP_DIR
  else process.env.THREA_HARNESSD_MCP_DIR = savedDir
  if (savedIdentities === undefined) delete process.env.THREA_HARNESSD_IDENTITIES_DIR
  else process.env.THREA_HARNESSD_IDENTITIES_DIR = savedIdentities
  rmSync(root, { recursive: true, force: true })
})

function guardDir(): void {
  if (!mcpConfigDir().startsWith(root)) throw new Error(`MCP dir override did not take: ${mcpConfigDir()}`)
}

test("a named model and thinking level reach each runtime's own launch flags", () => {
  expect(piLaunchArgs("/opt/pi", "runtime-session", { model: "openai-codex/gpt-5.6-sol", thinking: "high" })).toEqual([
    "/opt/pi",
    "--session-id",
    "runtime-session",
    "--model",
    "openai-codex/gpt-5.6-sol",
    "--thinking",
    "high",
  ])
  expect(
    claudeLaunchArgs({ claudeBin: "claude", name: "a", channel: "c", choice: { model: "opus", thinking: "high" } })
  ).toEqual([
    "claude",
    "--name",
    "threa.a",
    "--autocompact",
    "200k",
    "--model",
    "opus",
    "--effort",
    "high",
    "--dangerously-skip-permissions",
  ])
  expect(claudeLaunchArgs({ claudeBin: "claude", name: "a", channel: "c" })).toEqual([
    "claude",
    "--name",
    "threa.a",
    "--autocompact",
    "200k",
    "--dangerously-skip-permissions",
  ])
})

test("an attached Claude launch ignores an ambient parent key without recording a secret", () => {
  const identity = {
    instanceId: "cc-child",
    runtimeSessionId: "11111111-2222-4333-8444-555555555555",
  }
  const args = ["claude", "--dangerously-load-development-channels", "server:threa-channel"]
  const attached = claudeLaunchCommand(args, identity, {}, "wait", "error", "stream_root", "stream_child")
  const standalone = claudeLaunchCommand(args, identity)
  const resumedRoot = claudeLaunchCommand(args, identity, {}, "wait", "error", "stream_root", "stream_root")

  expect(attached).toContain("'THREA_API_KEY='")
  expect(parseClaudeLaunch(attached)?.environment).toContainEqual({ name: "THREA_API_KEY", value: "" })
  expect(parseClaudeLaunch(attached.replace("THREA_API_KEY=", "THREA_API_KEY=secret"))).toBeUndefined()
  expect(standalone).not.toContain("THREA_API_KEY")
  expect(resumedRoot).not.toContain("THREA_API_KEY")
})

test("Pi remote linking retries a command lost during startup and stops after the link is persisted", async () => {
  const linked = {
    instanceId: "pi-instance",
    rootStreamId: "stream_scratchpad",
    scratchpadUrl: "https://app.threa.io/w/workspace/s/stream_scratchpad",
  }
  const sleeps: number[] = []
  let commands = 0
  let session: typeof linked | undefined

  const result = await linkPiRemoteSession({
    expectedInstanceId: linked.instanceId,
    attempts: 3,
    bootWaitMs: 8_000,
    responseWaitMs: 6_000,
    retryBackoffMs: 1_000,
    maxRetryBackoffMs: 4_000,
    sleep: async (ms) => {
      sleeps.push(ms)
      if (commands === 2 && ms === 6_000) session = linked
    },
    sendRemoteCommand: () => {
      commands++
    },
    readSession: () => session,
  })

  expect(result).toEqual(linked)
  expect({ commands, sleeps }).toEqual({ commands: 2, sleeps: [8_000, 6_000, 1_000, 6_000] })
})

test("parking a Pi session renames only that session's transcripts", () => {
  const sessionsDir = join(root, "pi-sessions")
  const projectDir = join(sessionsDir, "a-project")
  mkdirSync(projectDir, { recursive: true })
  const target = join(projectDir, "2026-01-01T00-00-00-000Z_11111111-2222-3333-4444-555555555555.jsonl")
  const unrelated = join(projectDir, "2026-01-01T00-00-00-000Z_99999999-8888-7777-6666-555555555555.jsonl")
  writeFileSync(target, "{}\n")
  writeFileSync(unrelated, "{}\n")

  const parked = parkPiSessionFiles("11111111-2222-3333-4444-555555555555", { sessionsDir })

  expect(parked).toEqual([target])
  expect(existsSync(target)).toBe(false)
  expect(existsSync(unrelated)).toBe(true)
  expect(readdirSync(projectDir).filter((entry) => entry.includes(".cleared-"))).toHaveLength(1)
})

function errnoError(code: string): Error {
  return Object.assign(new Error(`${code}: operation failed`), { code })
}

test("a park that cannot read or rename fails loudly instead of acking a fresh start", () => {
  const sessionsDir = join(root, "pi-unreadable")
  const projectDir = join(sessionsDir, "a-project")
  mkdirSync(projectDir, { recursive: true })
  const target = join(projectDir, "2026-01-01T00-00-00-000Z_11111111-2222-3333-4444-555555555555.jsonl")
  writeFileSync(target, "{}\n")

  expect(() =>
    parkPiSessionFiles("11111111-2222-3333-4444-555555555555", {
      sessionsDir,
      readdir: (path) => {
        if (path === sessionsDir) return readdirSync(path)
        throw errnoError("EACCES")
      },
    })
  ).toThrow(projectDir)

  expect(() =>
    parkPiSessionFiles("11111111-2222-3333-4444-555555555555", {
      sessionsDir,
      readdir: () => {
        throw errnoError("EIO")
      },
    })
  ).toThrow(sessionsDir)

  expect(() =>
    parkPiSessionFiles("11111111-2222-3333-4444-555555555555", {
      sessionsDir,
      rename: () => {
        throw errnoError("EPERM")
      },
    })
  ).toThrow(target)

  expect(existsSync(target)).toBe(true)
})

let savedFetch: typeof fetch

beforeEach(() => {
  savedFetch = globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = savedFetch
})

test("the attach prelink body carries attachTo and neither ifArchived nor labelName", async () => {
  let captured: { url: string; init: RequestInit } | undefined
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    captured = { url: String(url), init }
    return new Response(JSON.stringify({ data: { rootStreamId: "stream_root", activeStreamId: "stream_thread" } }), {
      status: 200,
    })
  }) as any

  const link = await prelinkThreadSession(
    { baseUrl: "https://app.threa.io", workspaceId: "workspace", apiKey: "key" },
    {
      runtimeKind: "claude-code-channel",
      instanceId: "cc-1",
      runtimeSessionId: "ccs-1",
      displayName: "Claude Code - repo",
      localCwd: "/repo",
      attachTo: { rootStreamId: "stream_root", anchorId: "msg_anchor" },
    }
  )

  expect(link).toEqual({ rootStreamId: "stream_root", activeStreamId: "stream_thread" })
  expect(captured?.url).toBe("https://app.threa.io/api/v1/workspaces/workspace/bot-runtime/sessions")
  expect(JSON.parse(String(captured?.init.body))).toEqual({
    runtimeKind: "claude-code-channel",
    instanceId: "cc-1",
    runtimeSessionId: "ccs-1",
    displayName: "Claude Code - repo",
    localCwd: "/repo",
    attachTo: { rootStreamId: "stream_root", anchorId: "msg_anchor" },
  })
})

test("requireThreadSessionTarget rejects an ambient key when the runtime has no explicit identity", () => {
  const savedWorkspace = process.env.THREA_WORKSPACE_ID
  const savedApiKey = process.env.THREA_API_KEY
  process.env.THREA_WORKSPACE_ID = "workspace"
  process.env.THREA_API_KEY = "parent-key"
  try {
    expect(() => requireThreadSessionTarget({}, "link the Pi thread session")).toThrow(
      "no runtime-specific Threa credentials found to link the Pi thread session"
    )
  } finally {
    if (savedWorkspace === undefined) delete process.env.THREA_WORKSPACE_ID
    else process.env.THREA_WORKSPACE_ID = savedWorkspace
    if (savedApiKey === undefined) delete process.env.THREA_API_KEY
    else process.env.THREA_API_KEY = savedApiKey
  }
})

const THREA_CLI = { cliEntry: "/repo/packages/cli/src/cli.ts", configPath: "/cfg/ccs-threa.json" }

function threaServerEntry(): Record<string, unknown> {
  return {
    type: "stdio",
    command: "bun",
    args: [THREA_CLI.cliEntry, "mcp", "serve"],
    env: { THREA_CONFIG: THREA_CLI.configPath },
  }
}

function channelServerEntry(entry: string, sessionId: string): Record<string, unknown> {
  return {
    type: "stdio",
    command: "bun",
    args: [entry],
    env: {
      THREA_CHANNEL_SERVER_KEY: "threa-channel",
      THREA_CHANNEL_HOOK_SOCKET: join(root, "mcp", `${sessionId}.sock`),
      THREA_CHANNEL_HOOK_SETTINGS: join(root, "mcp", `${sessionId}.settings.json`),
    },
  }
}

test("a channel config installs Stop and StopFailure hooks that forward to the session's socket", () => {
  guardDir()
  const path = writeChannelMcpConfig("ccs-hooks", "threa-channel", "/entry/src/index.ts")
  const hook = {
    hooks: [
      {
        type: "command",
        command: `'bun' '/entry/src/stop-hook-forwarder.ts' '${join(root, "mcp", "ccs-hooks.sock")}'`,
        timeout: 5,
      },
    ],
  }

  expect({
    paths: stopHookPaths(path),
    settings: JSON.parse(readFileSync(stopHookPaths(path).settings, "utf8")),
    launch: claudeLaunchArgs({ claudeBin: "claude", name: "a", channel: "threa-channel", mcpConfig: path }),
  }).toEqual({
    paths: { settings: join(root, "mcp", "ccs-hooks.settings.json"), socket: join(root, "mcp", "ccs-hooks.sock") },
    settings: { hooks: { Stop: [hook], StopFailure: [hook] } },
    launch: [
      "claude",
      "--name",
      "threa.a",
      "--autocompact",
      "200k",
      "--mcp-config",
      path,
      "--settings",
      join(root, "mcp", "ccs-hooks.settings.json"),
      "--dangerously-load-development-channels",
      "server:threa-channel",
      "--dangerously-skip-permissions",
    ],
  })
})

test("a session registers its own threa server alongside the channel, and only when asked", () => {
  guardDir()
  const withCli = writeChannelMcpConfig("ccs-cli", "threa-channel", "/entry/one.ts", THREA_CLI)
  const withoutCli = writeChannelMcpConfig("ccs-nocli", "threa-channel", "/entry/one.ts")

  expect(JSON.parse(readFileSync(withCli, "utf8"))).toEqual({
    mcpServers: { "threa-channel": channelServerEntry("/entry/one.ts", "ccs-cli"), threa: threaServerEntry() },
  })
  expect(JSON.parse(readFileSync(withoutCli, "utf8"))).toEqual({
    mcpServers: { "threa-channel": channelServerEntry("/entry/one.ts", "ccs-nocli") },
  })
})

function withThreaEnv<T>(env: { THREA_API_KEY?: string; THREA_WORKSPACE_ID?: string }, fn: () => T): T {
  const saved = { THREA_API_KEY: process.env.THREA_API_KEY, THREA_WORKSPACE_ID: process.env.THREA_WORKSPACE_ID }
  for (const [name, value] of Object.entries(env)) process.env[name] = value
  try {
    return fn()
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

test("should prefer the config key over THREA_API_KEY when credentials are for an attached thread", () => {
  const config = { apiKey: "child-key", baseUrl: "https://threa.test" }
  const keys = withThreaEnv({ THREA_API_KEY: "parent-key", THREA_WORKSPACE_ID: "ws_1" }, () => ({
    attached: sessionThreaCredentials(config, true)?.apiKey,
    standalone: sessionThreaCredentials(config)?.apiKey,
  }))
  expect(keys).toEqual({ attached: "child-key", standalone: "parent-key" })
})

test("should default THREA_E2E_KEY_STORE to file when the platform is linux and none is set", () => {
  const saved = process.env.THREA_E2E_KEY_STORE
  try {
    delete process.env.THREA_E2E_KEY_STORE
    const unset = { linux: e2eKeyStoreEnvironment("linux"), darwin: e2eKeyStoreEnvironment("darwin") }
    process.env.THREA_E2E_KEY_STORE = "keyring"
    expect({ unset, chosen: e2eKeyStoreEnvironment("linux") }).toEqual({
      unset: { linux: { THREA_E2E_KEY_STORE: "file" }, darwin: {} },
      chosen: { THREA_E2E_KEY_STORE: "keyring" },
    })
  } finally {
    if (saved === undefined) delete process.env.THREA_E2E_KEY_STORE
    else process.env.THREA_E2E_KEY_STORE = saved
  }
})

test("should resolve a Claude Code session's key settings as its channel does: launch store, environment, then config file", () => {
  const config = { keyScope: "Identity", keyStore: "keychain", keyDir: "/cfg/keys", bikPath: "/cfg/bik.json" }
  const identity = { instanceId: "hds-starter", apiKey: "threa_bk_synthetic" }
  const resolved = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv, overrides = {}) =>
    claudeSessionKeySettings({ ...config, ...overrides }, identity, platform, env)

  expect({
    linux: resolved("linux", { THREA_E2E_KEY_DIR: "/env/keys" }),
    darwin: resolved("darwin", { THREA_BIK_PATH: "/env/bik.json", THREA_E2E_KEY_SCOPE: "host" }),
    defaults: resolved(
      "darwin",
      {},
      { keyScope: undefined, keyStore: undefined, keyDir: undefined, bikPath: undefined }
    ),
    refusedScope: resolved("linux", { THREA_E2E_KEY_SCOPE: "machine" }),
    refusedStore: resolved("darwin", { THREA_E2E_KEY_STORE: "keyring" }),
  }).toEqual({
    linux: {
      scope: "identity",
      store: "file",
      dir: "/env/keys",
      legacyPath: "/cfg/bik.json",
      instanceId: "hds-starter",
      identitySeed: "threa_bk_synthetic",
    },
    darwin: {
      scope: "host",
      store: "keychain",
      dir: "/cfg/keys",
      legacyPath: "/env/bik.json",
      instanceId: "hds-starter",
      identitySeed: "threa_bk_synthetic",
    },
    defaults: {
      scope: "host",
      store: undefined,
      dir: join(os.homedir(), ".threa", "e2e-keys"),
      legacyPath: join(os.homedir(), ".claude", "threa-channel", "bik.json"),
      instanceId: "hds-starter",
      identitySeed: "threa_bk_synthetic",
    },
    refusedScope: undefined,
    refusedStore: undefined,
  })
})

test("should pin on a Claude Code launch the key settings its starter resolves, so the pane's environment cannot differ", () => {
  const config = { keyScope: "identity", keyDir: "/cfg/keys" }
  const identity = { instanceId: "cc-started", runtimeSessionId: "brss_synthetic" }
  const names = ["THREA_BIK_PATH", "THREA_E2E_KEY_SCOPE", "THREA_E2E_KEY_DIR"] as const
  const saved = names.map((name) => [name, process.env[name]] as const)
  for (const name of names) delete process.env[name]
  process.env.THREA_BIK_PATH = "/env/bik.json"
  try {
    const args = ["claude", "--dangerously-load-development-channels", "server:threa-channel"]
    const launch = parseClaudeLaunch(claudeLaunchCommand(args, identity, config, "wait", "error", "stream_root"))
    const pinned = Object.fromEntries(
      (launch?.environment ?? [])
        .filter(({ name }) => /KEY_SCOPE|KEY_DIR|BIK_PATH/.test(name))
        .map(({ name, value }) => [name, value])
    )
    const settings = claudeSessionKeySettings(config, { instanceId: "starter", apiKey: "threa_bk_synthetic" })

    expect(pinned).toEqual({
      THREA_E2E_KEY_SCOPE: settings!.scope,
      THREA_E2E_KEY_DIR: settings!.dir,
      THREA_BIK_PATH: settings!.legacyPath,
    })
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

class OperatorDirPiSpawner extends PiRuntimeSpawner {
  constructor(private readonly dir: string) {
    super()
  }

  protected override profileFor(): Profile {
    return CWD_PROFILE
  }

  protected override createWorktree(): { worktree: string; branch: string } {
    return { worktree: this.dir, branch: "operator-branch" }
  }
}

const LINKED = {
  instanceId: "brsi_01KYQ8V2M3N4P5Q6R7S8T9V0WA",
  runtimeSessionId: "brss_01KYQ8V2M3N4P5Q6R7S8T9V0WB",
  rootStreamId: "stream_01KYQ8V2M3N4P5Q6R7S8T9V0WC",
}

function stubLinkedLaunch(runtime: "claude" | "pi", config: Record<string, unknown>, piLinksRoot?: string) {
  const configPath =
    runtime === "pi"
      ? join(root, ".pi", "agent", "threa-remote.json")
      : join(root, ".claude", "threa-channel", "config.json")
  mkdirSync(join(configPath, ".."), { recursive: true })
  writeFileSync(configPath, JSON.stringify(config))
  const folder = join(root, "scratch", "scratch-a1b2c3d4e5")
  mkdirSync(folder, { recursive: true })
  const windows: Array<{ session: string; cwd: string; command: string }> = []
  const keys: string[][] = []
  const tmuxSessions: Array<[string, boolean | undefined]> = []
  spyOn(os, "homedir").mockReturnValue(root)
  spyOn(shell, "commandExists").mockReturnValue(true)
  spyOn(shell, "run").mockReturnValue({ stdout: "", stderr: "", exitCode: 0 })
  spyOn(runtimes, "requireRuntimeBinary").mockReturnValue(`/opt/${runtime}/bin/${runtime}`)
  spyOn(tmux, "ensureTmuxSession").mockImplementation((session, create) => void tmuxSessions.push([session, create]))
  spyOn(tmux, "pickTmuxWindow").mockImplementation((_session, name) => name)
  spyOn(tmux, "createWindow").mockImplementation((session, _name, cwd, command) => {
    windows.push({ session, cwd, command })
    return { windowId: "@7", paneId: "%8" }
  })
  spyOn(tmux, "capturePane").mockReturnValue("ready")
  spyOn(tmux, "sendKeys").mockImplementation((_target, sent) => {
    keys.push(sent)
    if (!piLinksRoot) return
    const link = { instanceId: LINKED.instanceId, rootStreamId: piLinksRoot, enabled: true }
    writeFileSync(configPath, JSON.stringify({ ...config, linkedSessions: { [LINKED.runtimeSessionId]: link } }))
  })
  spyOn(claudeBoot, "acceptClaudeBootPrompts").mockResolvedValue({ settled: true, state: "idle", lastCapture: "" })
  const mint = spyOn(mintModule, "mintRuntimeIdentity").mockRejectedValue(new Error("a linked start must not mint"))
  const requests: string[] = []
  globalThis.fetch = (async (url: string) => {
    requests.push(String(url))
    return new Response("unexpected", { status: 500 })
  }) as any
  return { folder, configPath, windows, keys, tmuxSessions, mint, requests }
}

test("should launch a linked Claude session on Threa's ids pinned to its scratchpad, without minting or pre-linking", async () => {
  const stub = stubLinkedLaunch("claude", { baseUrl: "https://threa.test", workspaceId: "ws_1", apiKey: "claude-key" })
  let result
  try {
    result = await new ClaudeRuntimeSpawner().spawn({
      runtime: "claude",
      name: "scratch-a1b2c3d4e5",
      cwd: stub.folder,
      tmux: "agents",
      linked: LINKED,
    })
  } finally {
    mock.restore()
  }

  const launch = parseClaudeLaunch(stub.windows[0]!.command)
  const environment = Object.fromEntries(launch?.environment.map(({ name, value }) => [name, value]) ?? [])
  expect({
    windows: stub.windows.map(({ session, cwd }) => ({ session, cwd })),
    tmuxSessions: stub.tmuxSessions,
    environment: {
      instance: environment.THREA_INSTANCE_ID,
      session: environment.THREA_RUNTIME_SESSION_ID,
      root: environment.THREA_EXPECTED_ROOT_STREAM_ID,
      ifArchived: environment.THREA_COLD_START_IF_ARCHIVED,
      ifMissing: environment.THREA_COLD_START_IF_MISSING,
    },
    mintCalls: stub.mint.mock.calls.length,
    requests: stub.requests,
    profile: profileForWorktree(stub.folder, "claude-code-channel"),
    scratchpadUrl: result.scratchpadUrl,
    ids: { instanceId: result.instanceId, runtimeSessionId: result.runtimeSessionId },
  }).toEqual({
    windows: [{ session: "agents", cwd: stub.folder }],
    tmuxSessions: [["agents", true]],
    environment: {
      instance: LINKED.instanceId,
      session: LINKED.runtimeSessionId,
      root: LINKED.rootStreamId,
      ifArchived: "wait",
      ifMissing: "error",
    },
    mintCalls: 0,
    requests: [],
    profile: CWD_PROFILE,
    scratchpadUrl: `https://threa.test/w/ws_1/s/${LINKED.rootStreamId}`,
    ids: { instanceId: LINKED.instanceId, runtimeSessionId: LINKED.runtimeSessionId },
  })
})

test("should fail a linked Claude start that is blocked at a prompt, keeping its window on record", async () => {
  const stub = stubLinkedLaunch("claude", { baseUrl: "https://threa.test", workspaceId: "ws_1", apiKey: "claude-key" })
  spyOn(claudeBoot, "acceptClaudeBootPrompts").mockResolvedValue({
    settled: false,
    state: "blocked",
    lastCapture: "New prompt\n❯ No, exit\n  Yes, continue",
  })
  try {
    const error = await new ClaudeRuntimeSpawner()
      .spawn({ runtime: "claude", name: "scratch-a1b2c3d4e5", cwd: stub.folder, tmux: "agents", linked: LINKED })
      .catch((cause) => cause)
    expect(error).toBeInstanceOf(RuntimeSpawnError)
    expect({ message: String(error), window: error.partial.tmuxWindowId, url: error.partial.scratchpadUrl }).toEqual({
      message: expect.stringContaining("❯ No, exit"),
      window: "@7",
      url: `https://threa.test/w/ws_1/s/${LINKED.rootStreamId}`,
    })
  } finally {
    mock.restore()
  }
})

const PI_CONFIG = { baseUrl: "https://threa.test", workspaceId: "ws_1", apiKey: "pi-key", defaultLabel: "coding" }

async function withoutPiWaits<T>(run: () => Promise<T>): Promise<T> {
  const names = ["THREA_HARNESSD_PI_BOOT_WAIT_MS", "THREA_HARNESSD_PI_REMOTE_WAIT_MS"]
  const saved = names.map((name) => process.env[name])
  for (const name of names) process.env[name] = "0"
  try {
    return await run()
  } finally {
    names.forEach((name, index) => {
      const value = saved[index]
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    })
  }
}

test("should launch a linked Pi session under Threa's ids and wait for /remote-control to link its scratchpad", async () => {
  const stub = stubLinkedLaunch("pi", PI_CONFIG, LINKED.rootStreamId)
  let result
  try {
    result = await withoutPiWaits(() =>
      new PiRuntimeSpawner().spawn({
        runtime: "pi",
        name: "scratch-a1b2c3d4e5",
        cwd: stub.folder,
        tmux: "agents",
        linked: LINKED,
      })
    )
  } finally {
    mock.restore()
  }

  const launch = parsePiLaunch(stub.windows[0]!.command)
  const environment = (name: string) => launch?.environment.find((entry) => entry.name === name)?.value
  expect({
    cwd: stub.windows[0]!.cwd,
    sessionId: launch?.sessionId,
    instanceId: environment("THREA_INSTANCE_ID"),
    ifMissing: environment("THREA_COLD_START_IF_MISSING"),
    keys: stub.keys,
    scratchpadUrl: result.scratchpadUrl,
    profile: profileForWorktree(stub.folder, "pi-local"),
  }).toEqual({
    cwd: stub.folder,
    sessionId: LINKED.runtimeSessionId,
    instanceId: LINKED.instanceId,
    ifMissing: "error",
    keys: [["/remote-control", "Enter"]],
    scratchpadUrl: `https://threa.test/w/ws_1/s/${LINKED.rootStreamId}`,
    profile: CWD_PROFILE,
  })
})

test("should fail a linked Pi start when /remote-control links a different scratchpad", async () => {
  const stub = stubLinkedLaunch("pi", PI_CONFIG, "stream_other")
  try {
    await expect(
      withoutPiWaits(() =>
        new PiRuntimeSpawner().spawn({ runtime: "pi", name: "s", cwd: stub.folder, tmux: "agents", linked: LINKED })
      )
    ).rejects.toThrow(`does not match the attached scratchpad ${LINKED.rootStreamId}`)
  } finally {
    mock.restore()
  }
})

test("should record the pi-local profile snapshot before the session launches", async () => {
  const worktree = join(root, "operator-dir")
  mkdirSync(worktree)
  let atLaunch: Profile | undefined
  spyOn(os, "homedir").mockReturnValue(root)
  spyOn(shell, "commandExists").mockReturnValue(true)
  spyOn(runtimes, "requireRuntimeBinary").mockReturnValue("/opt/pi/bin/pi")
  spyOn(tmux, "ensureTmuxSession").mockImplementation(() => {})
  spyOn(tmux, "pickTmuxWindow").mockReturnValue("operator")
  spyOn(tmux, "createWindow").mockImplementation(() => {
    atLaunch = profileForWorktree(worktree, "pi-local")
    throw new Error("launch stopped by the test")
  })
  try {
    await expect(
      new OperatorDirPiSpawner(worktree).spawn({ runtime: "pi", name: "operator", tmux: "harness", noRemote: true })
    ).rejects.toThrow("launch stopped by the test")
  } finally {
    mock.restore()
  }

  expect(atLaunch).toEqual(CWD_PROFILE)
})
