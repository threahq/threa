import { Database } from "bun:sqlite"
import { afterEach, expect, mock, spyOn, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fetchScratchpadStatus, preflightRuntimeSession } from "./resume"
import { runtimeIdentityFor } from "./discovery"
import { kickAgent, restoredSessionMatches, reviveAgent, type ReviveDeps, type ReviveOutcome } from "./commands"
import { readInventory, upsertAgent } from "./inventory"
import { acquireProcessLock } from "./lock"
import { deriveClaudeRuntimeIdentity } from "./spawners"
import type { ManagedAgent, ResumeOptions } from "./types"
import { runWatchLoop } from "./watch"

afterEach(() => mock.restore())

function agent(overrides: Partial<ManagedAgent> = {}): ManagedAgent {
  return {
    id: "claude-1",
    name: "repair",
    runtime: "claude",
    status: "online",
    command: ["threa-harnessd", "spawn", "claude"],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  }
}

test("migrates legacy inventory and persists runtime identity", () => {
  const previousPath = process.env.THREA_HARNESSD_INVENTORY
  const path = join(mkdtempSync(join(tmpdir(), "harnessd-inventory-")), "inventory.sqlite")
  const db = new Database(path)
  db.exec(`
    CREATE TABLE managed_agents (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, runtime TEXT NOT NULL, status TEXT NOT NULL,
      worktree TEXT, branch TEXT, tmux_session TEXT, tmux_window TEXT, scratchpad_url TEXT,
      command_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_output TEXT,
      tmux_window_id TEXT
    )
  `)
  db.close()
  process.env.THREA_HARNESSD_INVENTORY = path
  try {
    const managed = agent({
      instanceId: "cc-one",
      runtimeSessionId: "ccs-one",
      tmuxPaneId: "%8",
      probeFailures: 3,
      probeBackoffUntil: "2026-07-20T12:00:00.000Z",
    })
    upsertAgent(managed)
    expect(readInventory()).toEqual([managed])
    const cleared = { ...managed, probeFailures: undefined, probeBackoffUntil: undefined }
    upsertAgent(cleared)
    expect(readInventory()).toEqual([cleared])
  } finally {
    if (previousPath === undefined) delete process.env.THREA_HARNESSD_INVENTORY
    else process.env.THREA_HARNESSD_INVENTORY = previousPath
  }
})

test("kick discovers a live unmanaged Claude channel pane by runtime session id", () => {
  const previousPath = process.env.THREA_HARNESSD_INVENTORY
  const inventory = join(mkdtempSync(join(tmpdir(), "harnessd-unmanaged-kick-")), "missing.sqlite")
  process.env.THREA_HARNESSD_INVENTORY = inventory
  try {
    const sent: Array<{ target: string; keys: string[] }> = []
    kickAgent(
      "ccs-one",
      (target, keys) => sent.push({ target, keys }),
      () => ({
        sessionName: "1",
        windowName: "standalone",
        windowId: "@7",
        paneId: "%8",
        panePid: 33336,
        cwd: "/repo/threa.standalone",
        startCommand: "claude --dangerously-load-development-channels server:threa-channel",
      })
    )
    expect(sent).toEqual([{ target: "%8", keys: ["Enter"] }])
    expect(existsSync(inventory)).toBeFalse()
  } finally {
    if (previousPath === undefined) delete process.env.THREA_HARNESSD_INVENTORY
    else process.env.THREA_HARNESSD_INVENTORY = previousPath
  }
})

test("watch loop keeps reconciling after a failed pass", async () => {
  let passes = 0
  const sleeps: number[] = []
  const errors: unknown[] = []
  await runWatchLoop({
    runPass: async () => {
      passes += 1
      if (passes === 1) throw new Error("offline")
      if (passes === 2) return 24_000
    },
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    intervalMs: 12_000,
    onError: (error) => errors.push(error),
    maxPasses: 3,
  })
  expect({ passes, sleeps, error: String(errors[0]) }).toEqual({
    passes: 3,
    sleeps: [12_000, 24_000],
    error: "Error: offline",
  })
})

test("restore events require an exact root and runtime identity match", () => {
  const target = {
    botId: "bot_1",
    rootStreamId: "stream_1",
    instanceId: "inst_1",
    runtimeSessionId: "session_1",
  }
  expect(restoredSessionMatches({ ...target }, target)).toBe(true)
  expect(restoredSessionMatches({ ...target, instanceId: "inst_2" }, target)).toBe(false)
  expect(restoredSessionMatches({ ...target, runtimeSessionId: "session_2" }, target)).toBe(false)
  expect(restoredSessionMatches({ ...target, rootStreamId: "stream_2" }, target)).toBe(false)
})

test("classifies active, archived, inaccessible, and unavailable scratchpads", async () => {
  const fetchMock = spyOn(globalThis, "fetch")
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: { id: "stream_1" } }), { status: 200 }))
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify({ data: { id: "stream_1", archivedAt: "2026-07-01T00:00:00.000Z" } }), {
      status: 200,
    })
  )
  fetchMock.mockResolvedValueOnce(new Response("not found", { status: 404 }))
  fetchMock.mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
  const params = { baseUrl: "https://app.threa.io", workspaceId: "ws_1", apiKey: "key", streamId: "stream_1" }
  expect(await fetchScratchpadStatus(params)).toBe("active")
  expect(await fetchScratchpadStatus(params)).toBe("archived")
  expect(await fetchScratchpadStatus(params)).toBe("inaccessible")
  expect(await fetchScratchpadStatus(params)).toBe("unavailable")
})

test("preflights revival with ifArchived=wait and refuses a root mismatch", async () => {
  const fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ data: { rootStreamId: "stream_other" } }), { status: 200 })
  )
  const result = await preflightRuntimeSession({
    baseUrl: "https://app.threa.io",
    workspaceId: "ws_1",
    apiKey: "key",
    runtimeKind: "claude-code-channel",
    instanceId: "cc-one",
    runtimeSessionId: "ccs-one",
    displayName: "Claude Code - repair",
    localCwd: "/repo/repair",
    expectedRootStreamId: "stream_expected",
  })
  expect(result).toEqual({
    status: "mismatch",
    rootStreamId: "stream_other",
    expectedRootStreamId: "stream_expected",
  })
  const request = fetchMock.mock.calls[0]?.[1] as RequestInit
  expect(JSON.parse(String(request.body))).toMatchObject({
    runtimeKind: "claude-code-channel",
    instanceId: "cc-one",
    runtimeSessionId: "ccs-one",
    ifArchived: "wait",
    ifMissing: "error",
  })
  expect(String(request.body)).not.toContain("replace")
})

const REVIVE_ENV_KEYS = [
  "THREA_BASE_URL",
  "THREA_WORKSPACE_ID",
  "THREA_API_KEY",
  "THREA_DISPLAY_NAME",
  "THREA_DEFAULT_LABEL",
  "THREA_INSTANCE_ID",
  "THREA_RUNTIME_SESSION_ID",
  "THREA_HARNESSD_WATCH_INTERVAL_MS",
] as const

function reviveDeps(overrides: Partial<ReviveDeps> = {}): ReviveDeps {
  return {
    claudeConfig: { workspaceId: "ws_1", apiKey: "key" },
    piConfig: { workspaceId: "ws_1", apiKey: "key" },
    paneStatus: () => "missing",
    unblockAlivePane: async () => undefined,
    claudeProcessesIn: () => [],
    pathExists: () => true,
    scratchpadStatus: async () => "active",
    preflight: async () => ({ status: "linked", rootStreamId: "stream_01ABCDEF" }),
    restoreWorktree: () => {
      throw new Error("restoreWorktree must not be called")
    },
    restorableWorktree: () => ({ repo: "/tmp/repo" }),
    piLink: () => undefined,
    claudeIdentity: (managed, config) =>
      runtimeIdentityFor({ cwd: managed.worktree ?? "", agent: managed, identities: [], attested: [], config }),
    resumeRuntime: async () => {
      throw new Error("resumeRuntime must not be called")
    },
    persist: () => {},
    killWindow: () => {
      throw new Error("killWindow must not be called")
    },
    ...overrides,
  }
}

function linkedAgent(overrides: Partial<ManagedAgent> = {}): ManagedAgent {
  return agent({
    scratchpadUrl: "https://app.threa.io/w/ws_1/s/stream_01ABCDEF",
    worktree: "/tmp/worktrees/repair",
    instanceId: "cc-one",
    runtimeSessionId: "ccs-one",
    ...overrides,
  })
}

async function runRevive(
  managed: ManagedAgent,
  options: ResumeOptions,
  deps: ReviveDeps,
  target?: Parameters<typeof reviveAgent>[3]
): Promise<ReviveOutcome | undefined> {
  const saved = REVIVE_ENV_KEYS.map((key) => [key, process.env[key]] as const)
  for (const key of REVIVE_ENV_KEYS) delete process.env[key]
  try {
    return await reviveAgent(managed, options, deps, target)
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

test("up skips archived and inaccessible scratchpads without launching", async () => {
  const archived = await runRevive(linkedAgent(), {}, reviveDeps({ scratchpadStatus: async () => "archived" }))
  expect(archived?.status).toBe("skipped archived")
  const inaccessible = await runRevive(linkedAgent(), {}, reviveDeps({ scratchpadStatus: async () => "inaccessible" }))
  expect(inaccessible?.status).toBe("skipped inaccessible")
})

test.each(["inaccessible", "archived"] as const)(
  "a %s scratchpad records an escalating probe backoff under its own verdict",
  async (status) => {
    const persisted: ManagedAgent[] = []
    const deps = reviveDeps({ scratchpadStatus: async () => status, persist: (managed) => persisted.push(managed) })
    await runRevive(linkedAgent(), {}, deps)
    await runRevive(linkedAgent({ probeFailures: 4 }), {}, deps)

    expect(persisted.map((managed) => managed.probeFailures)).toEqual([1, 5])
    expect(persisted.map((managed) => managed.probeVerdict)).toEqual([status, status])
    const [first, fifth] = persisted.map((managed) => Date.parse(managed.probeBackoffUntil!) - Date.now())
    expect(first).toBeGreaterThan(60_000)
    expect(fifth).toBeGreaterThan(first)
  }
)

test("unarchiving revives immediately even when the row carries a probe backoff", async () => {
  const probes: string[] = []
  const deps = reviveDeps({
    scratchpadStatus: async () => {
      probes.push("status")
      return "active"
    },
  })
  const target = { botId: "bot_1", rootStreamId: "stream_01ABCDEF", instanceId: "cc-one", runtimeSessionId: "ccs-one" }
  const backedOff = linkedAgent({
    probeFailures: 9,
    probeBackoffUntil: new Date(Date.now() + 6 * 3_600_000).toISOString(),
  })

  expect(await runRevive(backedOff, { dryRun: true, respectProbeBackoff: true }, deps, target)).toEqual({
    status: "would start",
    detail: "https://app.threa.io/w/ws_1/s/stream_01ABCDEF",
  })
  expect(probes).toEqual(["status"])
})

test("up skips an already-running agent before touching the network", async () => {
  const calls: string[] = []
  const deps = reviveDeps({
    paneStatus: () => "found",
    scratchpadStatus: async () => {
      calls.push("status")
      return "active"
    },
  })
  expect(await runRevive(linkedAgent(), {}, deps)).toEqual({ status: "already running" })
  expect(calls).toEqual([])
})

test("up refuses to launch into a worktree a live Claude already occupies", async () => {
  // The 2026-07-28 duplicate storm: the pane lookup reported nothing nine
  // passes running and each one started another Claude on the same runtime
  // session. The process table is the second, tmux-independent opinion.
  const launches: string[] = []
  const deps = reviveDeps({
    paneStatus: () => "missing",
    claudeProcessesIn: () => [18241, 22445],
    resumeRuntime: async (agent) => {
      launches.push(agent.name)
      throw new Error("resumeRuntime must not be called")
    },
  })

  expect(await runRevive(linkedAgent(), {}, deps)).toEqual({
    status: "skipped occupied",
    detail: "Claude already running in /tmp/worktrees/repair (pid 18241, 22445)",
  })
  expect(launches).toEqual([])
})

test("up starts an eligible agent and records it online", async () => {
  const persisted: ManagedAgent[] = []
  const deps = reviveDeps({
    resumeRuntime: async (managed) => ({
      worktree: managed.worktree!,
      branch: managed.branch ?? managed.name,
      tmuxSession: "threa-agents",
      tmuxWindow: "repair",
      tmuxWindowId: "@7",
      tmuxPaneId: "%8",
      scratchpadUrl: managed.scratchpadUrl,
      instanceId: managed.instanceId,
      runtimeSessionId: managed.runtimeSessionId,
      output: "ok",
    }),
    persist: (managed) => {
      persisted.push(managed)
    },
  })
  expect(await runRevive(linkedAgent(), {}, deps)).toEqual({ status: "started", detail: "bypass enabled" })
  expect(persisted).toEqual([
    expect.objectContaining({
      status: "online",
      tmuxWindowId: "@7",
      tmuxPaneId: "%8",
      instanceId: "cc-one",
      runtimeSessionId: "ccs-one",
    }),
  ])
})

test("a scratchpad archived during launch is killed, not recorded online", async () => {
  let statusCalls = 0
  const killed: string[] = []
  const persisted: ManagedAgent[] = []
  const deps = reviveDeps({
    scratchpadStatus: async () => (++statusCalls === 1 ? "active" : "archived"),
    resumeRuntime: async (managed) => ({
      worktree: managed.worktree!,
      branch: managed.branch ?? managed.name,
      tmuxSession: "threa-agents",
      tmuxWindow: "repair",
      tmuxWindowId: "@7",
      tmuxPaneId: "%8",
      scratchpadUrl: managed.scratchpadUrl,
      instanceId: managed.instanceId,
      runtimeSessionId: managed.runtimeSessionId,
      output: "ok",
    }),
    persist: (managed) => {
      persisted.push(managed)
    },
    killWindow: (windowId) => {
      killed.push(windowId)
    },
  })
  expect(await runRevive(linkedAgent(), {}, deps)).toEqual({
    status: "skipped archived",
    detail: "scratchpad state changed during launch; window killed",
  })
  expect({ killed, persisted: persisted.map((entry) => entry.status) }).toEqual({
    killed: ["@7"],
    persisted: ["error"],
  })
})

test("a persist failure after launch kills the window instead of leaving it untracked", async () => {
  const killed: string[] = []
  const deps = reviveDeps({
    resumeRuntime: async (managed) => ({
      worktree: managed.worktree!,
      branch: managed.branch ?? managed.name,
      tmuxSession: "threa-agents",
      tmuxWindow: "repair",
      tmuxWindowId: "@7",
      tmuxPaneId: "%8",
      scratchpadUrl: managed.scratchpadUrl,
      instanceId: managed.instanceId,
      runtimeSessionId: managed.runtimeSessionId,
      output: "ok",
    }),
    persist: () => {
      throw new Error("SQLITE_BUSY")
    },
    killWindow: (windowId) => {
      killed.push(windowId)
    },
  })
  expect(await runRevive(linkedAgent(), {}, deps)).toEqual({
    status: "failed",
    detail: "inventory write failed after launch; window killed: SQLITE_BUSY",
  })
  expect(killed).toEqual(["@7"])
})

test("process lock steals from a dead holder, times out on a live one, and releases only its own", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "harnessd-lock-")), "resume-active.lock")
  writeFileSync(path, "11111")
  const release = await acquireProcessLock(path, { pid: 22222, isAlive: () => false, sleep: async () => {} })
  expect(readFileSync(path, "utf8")).toBe("22222")
  expect(
    acquireProcessLock(path, { pid: 33333, isAlive: () => true, sleep: async () => {}, timeoutMs: 0 })
  ).rejects.toThrow("held by pid 22222")
  writeFileSync(path, "44444")
  release()
  expect(readFileSync(path, "utf8")).toBe("44444")
})

test("a revival derives identity from the worktree, never from the caller's environment", async () => {
  // Every Claude channel session exports THREA_INSTANCE_ID and
  // THREA_RUNTIME_SESSION_ID in its launch env, so `harnessd` run from inside
  // one used to mint that session's identity for a DIFFERENT worktree: the new
  // session linked to the caller's scratchpad and overwrote its harness link.
  // Observed live on 2026-07-28 by spawning `threa.test` from a channel session.
  // The other tests scrub these keys before running, which is precisely what
  // kept the bug invisible — this one sets them on purpose.
  const saved = [process.env.THREA_INSTANCE_ID, process.env.THREA_RUNTIME_SESSION_ID] as const
  process.env.THREA_INSTANCE_ID = "cc-someone-else"
  process.env.THREA_RUNTIME_SESSION_ID = "ccs-someone-else"
  const preflights: Array<{ instanceId: string; runtimeSessionId: string }> = []
  try {
    const deps = reviveDeps({
      preflight: async (params) => {
        preflights.push({ instanceId: params.instanceId, runtimeSessionId: params.runtimeSessionId })
        return { status: "linked", rootStreamId: "stream_01ABCDEF" }
      },
    })
    // No recorded identity, so it has to be derived from the worktree.
    await reviveAgent(linkedAgent({ instanceId: undefined, runtimeSessionId: undefined }), {}, deps)

    const derived = deriveClaudeRuntimeIdentity("/tmp/worktrees/repair")
    expect(preflights).toEqual([{ instanceId: derived.instanceId, runtimeSessionId: derived.runtimeSessionId }])
    expect(preflights[0]?.runtimeSessionId).not.toBe("ccs-someone-else")
  } finally {
    for (const [key, value] of [
      ["THREA_INSTANCE_ID", saved[0]],
      ["THREA_RUNTIME_SESSION_ID", saved[1]],
    ] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

const CLEAR_OWED_AT = "2026-08-10T12:00:00.000Z"

function launched(managed: ManagedAgent) {
  return {
    worktree: managed.worktree!,
    branch: managed.branch ?? managed.name,
    tmuxSession: "threa-agents",
    tmuxWindow: "repair",
    tmuxWindowId: "@7",
    tmuxPaneId: "%8",
    scratchpadUrl: managed.scratchpadUrl,
    instanceId: managed.instanceId,
    runtimeSessionId: managed.runtimeSessionId,
    output: "ok",
  }
}

test("should revive fresh when the row still owes a clear", async () => {
  const launches: Array<boolean | undefined> = []
  const persisted: ManagedAgent[] = []
  const deps = reviveDeps({
    resumeRuntime: async (managed, options) => {
      launches.push(options.fresh)
      return launched(managed)
    },
    persist: (managed) => void persisted.push(managed),
  })

  const outcome = await runRevive(linkedAgent({ clearPendingAt: CLEAR_OWED_AT }), {}, deps)

  expect({ outcome, launches, owed: persisted.map((managed) => managed.clearPendingAt) }).toEqual({
    outcome: { status: "started", detail: "bypass enabled" },
    launches: [true],
    owed: [undefined],
  })
})

test("should keep the owed clear on the row when the fresh relaunch fails", async () => {
  const persisted: ManagedAgent[] = []
  const deps = reviveDeps({
    resumeRuntime: async () => {
      throw new Error("tmux gone")
    },
    persist: (managed) => void persisted.push(managed),
  })

  await runRevive(linkedAgent({ clearPendingAt: CLEAR_OWED_AT }), {}, deps)

  expect(persisted.map(({ status, clearPendingAt }) => ({ status, clearPendingAt }))).toEqual([
    { status: "error", clearPendingAt: CLEAR_OWED_AT },
  ])
})

test("should skip a suspended row when its pane holds the placeholder", async () => {
  const probes: string[] = []
  const deps = reviveDeps({
    paneStatus: () => "missing",
    scratchpadStatus: async () => {
      probes.push("status")
      return "active"
    },
  })

  expect({ outcome: await runRevive(linkedAgent({ status: "suspended" }), {}, deps), probes }).toEqual({
    outcome: { status: "skipped suspended" },
    probes: [],
  })
})
