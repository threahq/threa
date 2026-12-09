import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BackfillOutcome } from "./backfill"
import type { TombstoneOutcome } from "./tombstone"
import { clearAgent, startupReconciliation, type ClearDeps } from "./commands"
import type { LocalTmuxPane } from "./discovery"
import type { ManagedAgent, ResumeOptions } from "./types"

let root: string
const previousIdentities = process.env.THREA_HARNESSD_IDENTITIES_DIR
const previousLinks = process.env.THREA_HARNESS_LINKS_DIR
const previousInventory = process.env.THREA_HARNESSD_INVENTORY

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harnessd-startup-"))
  process.env.THREA_HARNESSD_IDENTITIES_DIR = join(root, "identities")
  process.env.THREA_HARNESS_LINKS_DIR = join(root, "links")
  process.env.THREA_HARNESSD_INVENTORY = join(root, "inventory.sqlite")
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  const restore = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  restore("THREA_HARNESSD_IDENTITIES_DIR", previousIdentities)
  restore("THREA_HARNESS_LINKS_DIR", previousLinks)
  restore("THREA_HARNESSD_INVENTORY", previousInventory)
})

const recorded: BackfillOutcome[] = [{ subject: "/repo/a", disposition: "recorded" }]
const tombstoned: TombstoneOutcome[] = [{ subject: "claude-1", disposition: "tombstoned" }]

test("startupReconciliation backfills, then sweeps, then tombstones", async () => {
  const calls: string[] = []

  await startupReconciliation({
    backfill: () => {
      calls.push("backfill")
      return recorded
    },
    tombstone: async () => {
      calls.push("tombstone")
      return tombstoned
    },
    lock: async () => {
      calls.push("lock")
      return () => calls.push("release")
    },
    sweep: () => {
      calls.push("sweep")
    },
    log: (message) => calls.push(`log:${message}`),
  })

  expect(calls).toEqual([
    "lock",
    "backfill",
    "log:harnessd: identity backfill: 1 subject(s), 1 recorded",
    "release",
    "sweep",
    "lock",
    "tombstone",
    "log:harnessd: tombstone: 1 row(s), 1 tombstoned",
    "release",
  ])
})

test("a lock the startup pass cannot take is logged, and the sweep still runs", async () => {
  const swept: string[] = []
  const logged: string[] = []

  await startupReconciliation({
    backfill: () => [],
    tombstone: async () => [],
    lock: async () => {
      throw new Error("lock /tmp/resume-active.lock held by pid 4242 for over 600s")
    },
    sweep: () => void swept.push("sweep"),
    log: (message) => void logged.push(message),
  })

  expect(swept).toEqual(["sweep"])
  expect(logged.join("\n")).toContain("held by pid 4242")
})

const online: ManagedAgent = {
  id: "claude-1",
  name: "fix-sidebar",
  runtime: "claude",
  status: "online",
  worktree: "/repo/fix-sidebar",
  runtimeSessionId: "ccs-sidebar",
  command: [],
  createdAt: "2026-08-10T00:00:00.000Z",
  updatedAt: "2026-08-10T00:00:00.000Z",
}

const livePane: LocalTmuxPane = {
  sessionName: "threa-agents",
  windowName: "fix-sidebar",
  windowId: "@7",
  paneId: "%9",
  panePid: 4242,
  cwd: "/repo/fix-sidebar",
  startCommand: "claude --name threa.fix-sidebar",
}

function clearHarness(agent: ManagedAgent, overrides: Partial<ClearDeps> = {}) {
  const calls: string[] = []
  const killed: string[] = []
  const persisted: ManagedAgent[] = []
  const revived: Array<{ agent: ManagedAgent; options: ResumeOptions }> = []
  const deps: ClearDeps = {
    findAgent: () => agent,
    resolvePane: () => ({ status: "missing" }),
    killWindow: (windowId) => {
      calls.push("kill")
      killed.push(windowId)
    },
    claudePidsIn: () => [],
    sleep: async () => void calls.push("sleep"),
    lock: async () => {
      calls.push("lock")
      return () => void calls.push("release")
    },
    persist: (persistedAgent) => {
      calls.push("persist")
      persisted.push(persistedAgent)
    },
    revive: async (revivedAgent, options) => {
      calls.push("revive")
      revived.push({ agent: revivedAgent, options })
      return { status: "started" }
    },
    ...overrides,
  }
  return { calls, killed, persisted, revived, deps }
}

function paneSequence(first: ReturnType<ClearDeps["resolvePane"]>, rest: ReturnType<ClearDeps["resolvePane"]>) {
  let seen = 0
  return () => (seen++ === 0 ? first : rest)
}

describe("clearAgent", () => {
  test("kills the verified pane and relaunches fresh, holding the lock across both", async () => {
    const { calls, killed, persisted, revived, deps } = clearHarness(online, {
      resolvePane: paneSequence({ status: "found", pane: livePane }, { status: "missing" }),
    })

    await clearAgent("fix-sidebar", deps)

    expect(calls).toEqual(["lock", "persist", "kill", "revive", "release"])
    expect(killed).toEqual(["@7"])
    const stamped = persisted[0]
    const stamp = stamped?.clearPendingAt ?? ""
    expect(stamped).toEqual({ ...online, clearPendingAt: stamp, updatedAt: stamp })
    expect(stamp).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(revived).toEqual([{ agent: stamped!, options: { fresh: true } }])
  })

  test("refuses an unverified pane without killing or relaunching", async () => {
    const { calls, persisted, deps } = clearHarness(online, {
      resolvePane: () => ({ status: "unverified", pane: livePane, reason: "only a recycled tmux id (%9)" }),
    })

    await expect(clearAgent("fix-sidebar", deps)).rejects.toThrow("only a recycled tmux id")
    expect({ calls, persisted }).toEqual({ calls: ["lock", "release"], persisted: [] })
  })

  test("refuses an ambiguous pane without killing or relaunching", async () => {
    const { calls, persisted, deps } = clearHarness(online, {
      resolvePane: () => ({ status: "ambiguous", reason: "two panes claim ccs-sidebar" }),
    })

    await expect(clearAgent("fix-sidebar", deps)).rejects.toThrow("two panes claim ccs-sidebar")
    expect({ calls, persisted }).toEqual({ calls: ["lock", "release"], persisted: [] })
  })

  test("a runtime that will not drain relaunches nothing", async () => {
    const { calls, deps } = clearHarness(online, {
      resolvePane: () => ({ status: "found", pane: livePane }),
    })

    await expect(clearAgent("fix-sidebar", deps)).rejects.toThrow("did not exit within 15s")
    expect(calls.filter((call) => call === "sleep")).toHaveLength(60)
    expect(calls).not.toContain("revive")
    expect(calls.at(-1)).toBe("release")
  })

  test("clearing a stopped agent revives it, because clear is an explicit restart", async () => {
    const stopped = { ...online, status: "stopped" as const }
    const { revived, deps } = clearHarness(stopped)

    await clearAgent("fix-sidebar", deps)

    const stamp = revived[0]?.agent.clearPendingAt ?? ""
    expect(revived).toEqual([
      { agent: { ...stopped, status: "starting", clearPendingAt: stamp, updatedAt: stamp }, options: { fresh: true } },
    ])
  })
})
