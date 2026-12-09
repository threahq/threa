import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import * as os from "node:os"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  PiRuntimeSpawner,
  claudeLaunchCommand,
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
} from "./spawners"
import { parseClaudeLaunch } from "./discovery"
import { profileForWorktree } from "./identity-store"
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

/** A test that silently wrote the developer's real ~/.threa/harnessd would be worse than red. */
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
  // Threa's canonical `thinking` is Claude Code's `--effort`.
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
  // The Threa link in threa-remote.json is keyed by the session id, so the id
  // has to survive: renaming the transcript makes `pi --session-id` recreate an
  // empty one under the same id instead of resuming the old conversation.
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
  // `pi --session-id <id>` resumes whatever transcript is still on disk, so a
  // swallowed failure hands the user back the conversation they just cleared.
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
