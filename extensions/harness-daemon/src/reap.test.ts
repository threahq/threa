import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { HarnessLink } from "@threahq/harness-client"
import { OBSERVER_WARMUP_MS, REAP_AFTER_MS, reapArchivedWorktrees, type ReapDeps } from "./reap"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { LocalTmuxPane } from "./discovery"
import { DEFAULT_PROFILE, type Profile } from "./profiles"
import { suspendPlaceholderCommand } from "./suspend"
import type { ManagedAgent } from "./types"

type SuspendedAgent = Pick<ManagedAgent, "name" | "runtimeSessionId">

// Every dep is injected, but a defaulted one would silently read the developer's
// real stores — which is how a green test can depend on what happens to be in
// ~/.threa/harnessd. Point them at an empty directory so a leak fails loudly.
const ISOLATED = ["THREA_HARNESSD_IDENTITIES_DIR", "THREA_HARNESS_LINKS_DIR", "THREA_HARNESSD_INVENTORY"] as const
const saved = new Map<string, string | undefined>()

beforeAll(() => {
  const root = mkdtempSync(join(tmpdir(), "harnessd-reap-"))
  for (const name of ISOLATED) {
    saved.set(name, process.env[name])
    process.env[name] = join(root, name.toLowerCase())
  }
})

afterAll(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

const NOW = Date.parse("2026-07-27T12:00:00.000Z")
const WORKTREE = "/repo/threa.feature"

function link(overrides: Partial<HarnessLink> = {}): HarnessLink {
  return {
    runtimeKind: "claude-code-channel",
    runtimeSessionId: "ccs-abc",
    instanceId: "cc-abc",
    rootStreamId: "stream_root",
    worktree: WORKTREE,
    pid: 4242,
    updatedAt: "2026-07-27T10:00:00.000Z",
    ...overrides,
  }
}

function pane(overrides: Partial<LocalTmuxPane> = {}): LocalTmuxPane {
  return {
    sessionName: "threa-agents",
    windowName: "feature",
    windowId: "@7",
    paneId: "%8",
    panePid: 4242,
    cwd: WORKTREE,
    // A launch the resolver can tie back to the record's runtime session.
    startCommand:
      "env THREA_RUNTIME_SESSION_ID=ccs-abc claude --dangerously-load-development-channels server:threa-channel",
    ...overrides,
  }
}

interface Recorded {
  woundDown: string[]
  killed: string[]
  forgotten: string[]
  awaited: number[]
  retired: string[]
}

function makeDeps(overrides: Partial<ReapDeps> = {}): { deps: ReapDeps; recorded: Recorded } {
  const recorded: Recorded = { woundDown: [], killed: [], forgotten: [], awaited: [], retired: [] }
  const deps: ReapDeps = {
    links: () => [link()],
    identities: () => [],
    suspendedAgents: () => [],
    panes: () => [pane()],
    claudeProcessesIn: () => [],
    canonicalPath: (path) => path,
    scratchpadStatus: async () => "archived",
    // Long enough ago that the owning runtime has had its full chance.
    archivedAt: async () => new Date(NOW - REAP_AFTER_MS - 60_000).toISOString(),
    pathExists: () => true,
    windDown: (cwd) => {
      recorded.woundDown.push(cwd)
      return { pushed: true, removed: true }
    },
    profileFor: () => DEFAULT_PROFILE,
    teardown: () => ({ ok: true }),
    killWindow: (windowId) => void recorded.killed.push(windowId),
    awaitExit: async (pid) => void recorded.awaited.push(pid),
    forgetLink: (id) => void recorded.forgotten.push(id),
    forgetIdentities: (worktree) => {
      recorded.retired.push(worktree)
      return ["ccs-abc"]
    },
    now: () => NOW,
    log: () => {},
    ...overrides,
  }
  return { deps, recorded }
}

describe("reapArchivedWorktrees", () => {
  test("reaps a worktree whose scratchpad was archived past the margin", async () => {
    const { deps, recorded } = makeDeps()

    const [outcome] = await reapArchivedWorktrees(deps)

    expect(outcome).toMatchObject({ status: "reaped", worktree: WORKTREE })
    expect(recorded).toEqual({
      woundDown: [WORKTREE],
      killed: ["@7"],
      forgotten: ["ccs-abc"],
      awaited: [4242],
      retired: [WORKTREE],
    })
  })

  test("leaves the owning runtime its full detection window plus grace", async () => {
    // The runtime can take a socket-backstop poll to notice, then holds its own
    // grace. Reaping inside that would steal an unarchive from a live runtime.
    const { deps, recorded } = makeDeps({
      archivedAt: async () => new Date(NOW - REAP_AFTER_MS + 60_000).toISOString(),
    })

    const [outcome] = await reapArchivedWorktrees(deps)

    expect(outcome.status).toBe("skipped grace")
    expect(recorded.woundDown).toEqual([])
  })

  test("never touches an active scratchpad", async () => {
    const { deps, recorded } = makeDeps({ scratchpadStatus: async () => "active" })

    const [outcome] = await reapArchivedWorktrees(deps)

    expect(outcome.status).toBe("skipped active")
    expect(recorded).toEqual({ woundDown: [], killed: [], forgotten: [], awaited: [], retired: [] })
  })

  test("an unreadable scratchpad is never grounds to delete", async () => {
    // 403/404 is indistinguishable from a missing API-key scope.
    for (const status of ["inaccessible", "unavailable"] as const) {
      const { deps, recorded } = makeDeps({ scratchpadStatus: async () => status })

      const [outcome] = await reapArchivedWorktrees(deps)

      expect(outcome.status).toBe(`skipped ${status}`)
      expect(recorded.woundDown).toEqual([])
    }
  })

  test("refuses to guess when two panes share the worktree", async () => {
    const { deps, recorded } = makeDeps({
      panes: () => [pane(), pane({ windowId: "@9", paneId: "%10" })],
    })

    const [outcome] = await reapArchivedWorktrees(deps)

    expect(["skipped ambiguous", "skipped occupied"]).toContain(outcome.status)
    expect(recorded).toEqual({ woundDown: [], killed: [], forgotten: [], awaited: [], retired: [] })
  })

  test("refuses a worktree now occupied by a session the record does not own", async () => {
    // Worktree paths are stable per feature name and get reused. A record left
    // behind by a crashed runtime names a directory a different, LIVE session
    // now occupies; reaping on it would push and delete that session's work
    // under the label "scratchpad archived", and kill its window.
    const { deps, recorded } = makeDeps({
      panes: () => [
        pane({
          startCommand:
            "env THREA_RUNTIME_SESSION_ID=ccs-somebody-else claude --dangerously-load-development-channels server:threa-channel",
        }),
      ],
    })

    const [outcome] = await reapArchivedWorktrees(deps)

    expect(outcome.status).toBe("skipped occupied")
    expect(recorded).toEqual({ woundDown: [], killed: [], forgotten: [], awaited: [], retired: [] })
  })

  test("should refuse when the link's raw worktree canonicalizes to a pane cwd a stranger occupies", async () => {
    const { deps, recorded } = makeDeps({
      links: () => [link({ worktree: "/tmp/threa.feature" })],
      canonicalPath: (path) => (path.startsWith("/tmp/") ? `/private${path}` : path),
      panes: () => [
        pane({
          cwd: "/private/tmp/threa.feature",
          startCommand:
            "env THREA_RUNTIME_SESSION_ID=ccs-somebody-else claude --dangerously-load-development-channels server:threa-channel",
        }),
      ],
    })

    const [outcome] = await reapArchivedWorktrees(deps)

    expect({ status: outcome?.status, recorded }).toEqual({
      status: "skipped occupied",
      recorded: { woundDown: [], killed: [], forgotten: [], awaited: [], retired: [] },
    })
  })

  test("should skip an automatic pass when the observer has watched less than OBSERVER_WARMUP_MS", async () => {
    const young = makeDeps({ observingSinceMs: NOW - OBSERVER_WARMUP_MS + 1_000 })
    const warm = makeDeps({ observingSinceMs: NOW - OBSERVER_WARMUP_MS - 1_000 })

    const [youngOutcome] = await reapArchivedWorktrees(young.deps)
    const [warmOutcome] = await reapArchivedWorktrees(warm.deps)

    expect({
      young: { status: youngOutcome?.status, woundDown: young.recorded.woundDown },
      warm: { status: warmOutcome?.status, woundDown: warm.recorded.woundDown },
    }).toEqual({
      young: { status: "skipped observer too young", woundDown: [] },
      warm: { status: "reaped", woundDown: [WORKTREE] },
    })
  })

  test("refuses a worktree where a paneless Claude is still running", async () => {
    // A Claude detached from tmux, or whose window was killed while it kept
    // running, leaves no pane and is very much alive. Reaping on the pane scan
    // alone would push a half-done tree and delete the directory out from
    // under it.
    const { deps, recorded } = makeDeps({ panes: () => [], claudeProcessesIn: () => [9911] })

    const [outcome] = await reapArchivedWorktrees(deps)

    expect(outcome.status).toBe("skipped occupied")
    expect(outcome.detail).toContain("9911")
    expect(recorded).toEqual({ woundDown: [], killed: [], forgotten: [], awaited: [], retired: [] })
  })

  describe("a suspended session", () => {
    const agent: SuspendedAgent = { name: "feature", runtimeSessionId: "ccs-abc" }
    const placeholder = (owner: SuspendedAgent = agent) =>
      pane({ panePid: 9001, startCommand: suspendPlaceholderCommand(owner) })
    const untouched = { woundDown: [], killed: [], forgotten: [], awaited: [], retired: [] }

    test("reaps through the placeholder its suspend left in the pane", async () => {
      const { deps, recorded } = makeDeps({ panes: () => [placeholder()], suspendedAgents: () => [agent] })

      const [outcome] = await reapArchivedWorktrees(deps)

      expect(outcome).toMatchObject({ status: "reaped", worktree: WORKTREE })
      expect(recorded).toEqual({
        woundDown: [WORKTREE],
        killed: ["@7"],
        forgotten: ["ccs-abc"],
        awaited: [9001],
        retired: [WORKTREE],
      })
    })

    test("refuses when a Claude runs beside the placeholder", async () => {
      const { deps, recorded } = makeDeps({
        panes: () => [placeholder()],
        suspendedAgents: () => [agent],
        claudeProcessesIn: () => [5150],
      })

      const [outcome] = await reapArchivedWorktrees(deps)

      expect(outcome.status).toBe("skipped occupied")
      expect(outcome.detail).toContain("5150")
      expect(recorded).toEqual(untouched)
    })

    test("refuses a placeholder that names another agent", async () => {
      const { deps, recorded } = makeDeps({
        panes: () => [placeholder({ ...agent, name: "someone-else" })],
        suspendedAgents: () => [agent],
      })

      const [outcome] = await reapArchivedWorktrees(deps)

      expect(outcome.status).toBe("skipped occupied")
      expect(recorded).toEqual(untouched)
    })

    test("refuses a placeholder when the suspended row belongs to another session", async () => {
      const { deps, recorded } = makeDeps({
        panes: () => [placeholder()],
        suspendedAgents: () => [{ ...agent, runtimeSessionId: "ccs-other" }],
      })

      const [outcome] = await reapArchivedWorktrees(deps)

      expect(outcome.status).toBe("skipped occupied")
      expect(recorded).toEqual(untouched)
    })
  })

  test("refuses when a second, paneless Claude shares the record's worktree", async () => {
    // Killing the record's window does not stop the other one.
    const { deps, recorded } = makeDeps({ claudeProcessesIn: () => [4242, 5150] })

    const [outcome] = await reapArchivedWorktrees(deps)

    expect(outcome.status).toBe("skipped occupied")
    expect(outcome.detail).toContain("5150")
    expect(recorded).toEqual({ woundDown: [], killed: [], forgotten: [], awaited: [], retired: [] })
  })

  test("the window is closed before the wind-down removes the directory under it", async () => {
    // The removal is synchronous now, and the pane's shell sits in the
    // worktree — killing after would be removing it out from under a live shell.
    const order: string[] = []
    const { deps } = makeDeps({
      killWindow: () => void order.push("kill"),
      awaitExit: async () => void order.push("awaitExit"),
      windDown: () => {
        order.push("windDown")
        return { pushed: true, removed: true }
      },
    })

    await reapArchivedWorktrees(deps)

    // `tmux kill-window` returns on signal delivery, not on exit. Removing the
    // directory in that gap deletes the cwd of a Claude still flushing.
    expect(order).toEqual(["kill", "awaitExit", "windDown"])
  })

  test("the window closes even when the cleanup refuses, and the worktree is left behind", async () => {
    const { deps, recorded } = makeDeps({
      windDown: (cwd) => {
        recorded.woundDown.push(cwd)
        return {
          pushed: false,
          removed: false,
          reason: "branch 'HEAD' is protected or detached — leaving everything as is",
        }
      },
    })

    const [outcome] = await reapArchivedWorktrees(deps)

    expect(outcome.status).toBe("reaped, worktree left")
    expect(outcome.detail).toContain("pushed=false")
    expect(recorded.killed).toEqual(["@7"])
  })

  test("one failing link does not abort the sweep", async () => {
    const { deps, recorded } = makeDeps({
      links: () => [
        link({ runtimeSessionId: "boom", rootStreamId: "stream_boom", worktree: "/repo/threa.boom" }),
        link({ runtimeSessionId: "ok" }),
      ],
      panes: () => [],
      archivedAt: async (streamId) => {
        if (streamId === "stream_boom") throw new Error("threa unreachable")
        return new Date(NOW - REAP_AFTER_MS - 60_000).toISOString()
      },
    })

    const outcomes = await reapArchivedWorktrees(deps)

    expect(outcomes.map((o) => o.status)).toEqual(["skipped unavailable", "reaped"])
    expect(recorded.woundDown).toEqual([WORKTREE])
  })
})

test("a wind-down that could not remove the directory keeps the identity record", async () => {
  const { deps, recorded } = makeDeps({
    windDown: () => ({ pushed: true, removed: false, reason: "detached HEAD" }),
  })

  const outcomes = await reapArchivedWorktrees(deps, false)

  expect(outcomes[0]?.status).toBe("reaped, worktree left")
  // The directory is still there and the identity is still its own. Retiring it
  // would let the next mint hand that live directory a second id.
  expect(recorded.retired).toEqual([])
  expect(recorded.forgotten).toEqual(["ccs-abc"])
})

test("an occupied worktree two link records disagree about is never reaped", async () => {
  // recordHarnessLink supersedes by a RAW string compare while every reader
  // canonicalizes, so a trailing slash leaves both records alive. The mint
  // refuses on this state; so must the one pass that removes a directory.
  const { deps, recorded } = makeDeps({
    links: () => [link({ runtimeSessionId: "ccs-abc" }), link({ runtimeSessionId: "ccs-xyz" })],
  })

  const outcomes = await reapArchivedWorktrees(deps)

  expect(outcomes.map((outcome) => outcome.status)).toEqual(["skipped ambiguous", "skipped ambiguous"])
  expect(outcomes[0]?.detail).toContain("disagrees")
  expect(recorded).toEqual({ woundDown: [], killed: [], forgotten: [], awaited: [], retired: [] })
})

test("disagreeing records on an EMPTY worktree are drained, and the directory is left alone", async () => {
  // Empty means no PROCESS, not no owner: the other record may belong to a
  // scratchpad that is still active and a worktree that is merely dormant, so
  // pushing and force-removing it on THIS record's archived word destroys a live
  // session's work. The record is still dropped — reapLink is the only thing
  // that clears one — but nothing is destroyed while ownership is in doubt.
  const { deps, recorded } = makeDeps({
    links: () => [link({ runtimeSessionId: "ccs-abc" }), link({ runtimeSessionId: "ccs-xyz" })],
    panes: () => [],
  })

  const outcomes = await reapArchivedWorktrees(deps)

  expect(outcomes.map((outcome) => outcome.status)).toEqual(["drained contested record", "drained contested record"])
  expect(recorded.forgotten).toEqual(["ccs-abc", "ccs-xyz"])
  expect(recorded.woundDown).toEqual([])
  expect(recorded.retired).toEqual([])
})

test("a minted record naming the worktree a different session claims blocks the reap", async () => {
  // The promotion that made this necessary: the minted rung outranks an
  // ambiguous ledger, so a pane declaring nothing resolved to THIS record and
  // the branch below killed a live, differently-identified session's window.
  const { deps, recorded } = makeDeps({
    identities: () => [
      {
        runtimeSessionId: "ccs-stranger",
        instanceId: "cc-stranger",
        worktree: WORKTREE,
        runtimeKind: "claude-code-channel",
        mintedAt: "2026-07-29T00:00:00.000Z",
        source: "mint",
      },
    ],
  })

  const [outcome] = await reapArchivedWorktrees(deps)

  expect(outcome?.status).toBe("skipped ambiguous")
  expect(outcome?.detail).toContain("ccs-stranger")
  expect(recorded.killed).toEqual([])
  expect(recorded.woundDown).toEqual([])
})

describe("profile teardown and wind-down policy", () => {
  function existingProfile(overrides: Partial<Profile> = {}): Profile {
    return {
      name: "pi",
      provision: "existing",
      preserve: "commit+push",
      setup: [],
      teardown: [],
      ...overrides,
    } as Profile
  }

  test("teardown runs before the window is killed and before the wind-down", async () => {
    const order: string[] = []
    const { deps } = makeDeps({
      profileFor: () => existingProfile({ teardown: ["docker compose down"] }),
      teardown: (_cwd, commands) => {
        order.push(`teardown:${commands.join("|")}`)
        return { ok: true }
      },
      killWindow: () => void order.push("kill"),
      windDown: () => {
        order.push("windDown")
        return { pushed: true, removed: false }
      },
    })

    await reapArchivedWorktrees(deps)

    expect(order).toEqual(["teardown:docker compose down", "kill", "windDown"])
  })

  test("should wind down with preserve none when another runtime kind's identity record claims the directory", async () => {
    const policies: unknown[] = []
    const { deps } = makeDeps({
      profileFor: () => existingProfile({ preserve: "commit+push" }),
      identities: () => [
        {
          runtimeSessionId: "pi-coexisting",
          instanceId: "pi-coexisting",
          worktree: WORKTREE,
          runtimeKind: "pi-local",
          mintedAt: "2026-07-27T09:00:00.000Z",
          source: "mint",
        },
      ],
      windDown: (_cwd, _log, policy) => {
        policies.push(policy)
        return { pushed: false, removed: false }
      },
    })

    await reapArchivedWorktrees(deps)

    expect(policies).toEqual([{ preserve: "none", reclaim: false }])
  })

  test("a failing teardown refuses the wind-down and leaves everything on disk", async () => {
    const { deps, recorded } = makeDeps({
      profileFor: () => existingProfile({ teardown: ["false"] }),
      teardown: () => ({ ok: false, reason: "teardown command 'false' exit code 1" }),
    })

    const [outcome] = await reapArchivedWorktrees(deps)

    expect(outcome).toMatchObject({ status: "skipped teardown failed" })
    expect(outcome!.detail).toContain("exit code 1")
    expect(recorded).toEqual({ woundDown: [], killed: [], forgotten: [], awaited: [], retired: [] })
  })
})
