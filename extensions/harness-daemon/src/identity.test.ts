import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import type { HarnessLink } from "@threahq/harness-client"
import { buildIdentityRows, rowMatchesRef, summarizeIdentityRows, type IdentityRow } from "./identity"
import { deriveClaudeRuntimeIdentity } from "./spawners"
import type { LocalTmuxPane } from "./discovery"
import type { ManagedAgent } from "./types"

const HOST = "identity-test-host"
const WORKTREE = "/tmp/worktrees/feature"

function derived(worktree = WORKTREE): string {
  return deriveClaudeRuntimeIdentity(worktree, {}, HOST).runtimeSessionId
}

function agent(overrides: Partial<ManagedAgent> = {}): ManagedAgent {
  return {
    id: "claude-1",
    name: "feature",
    runtime: "claude",
    status: "online",
    worktree: WORKTREE,
    command: ["threa-harnessd", "spawn", "claude"],
    createdAt: "2026-07-28T00:00:00.000Z",
    updatedAt: "2026-07-28T00:00:00.000Z",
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
    startCommand:
      '"claude --name threa.feature --dangerously-load-development-channels server:threa-channel --dangerously-skip-permissions "',
    ...overrides,
  }
}

function declaring(runtimeSessionId: string, overrides: Partial<LocalTmuxPane> = {}): LocalTmuxPane {
  return pane({
    startCommand: `"env THREA_RUNTIME_SESSION_ID=${runtimeSessionId} claude --dangerously-load-development-channels server:threa-channel "`,
    ...overrides,
  })
}

function link(overrides: Partial<HarnessLink> = {}): HarnessLink {
  return {
    runtimeKind: "claude-code-channel",
    runtimeSessionId: "ccs-ledger",
    instanceId: "cc-ledger",
    rootStreamId: "stream_1",
    worktree: WORKTREE,
    pid: 4242,
    updatedAt: "2026-07-28T00:00:00.000Z",
    ...overrides,
  }
}

const originalLinksDir = process.env.THREA_HARNESS_LINKS_DIR
const originalIdentitiesDir = process.env.THREA_HARNESSD_IDENTITIES_DIR
let storeRoot: string

beforeEach(() => {
  storeRoot = mkdtempSync(join(tmpdir(), "harnessd-identity-"))
  process.env.THREA_HARNESSD_IDENTITIES_DIR = join(storeRoot, "identities")
})

afterEach(() => {
  rmSync(storeRoot, { recursive: true, force: true })
  if (originalLinksDir === undefined) delete process.env.THREA_HARNESS_LINKS_DIR
  else process.env.THREA_HARNESS_LINKS_DIR = originalLinksDir
  if (originalIdentitiesDir === undefined) delete process.env.THREA_HARNESSD_IDENTITIES_DIR
  else process.env.THREA_HARNESSD_IDENTITIES_DIR = originalIdentitiesDir
})

test("a recorded identity today's derivation no longer reproduces reports drifted", () => {
  const rows = buildIdentityRows({
    agents: [agent({ runtimeSessionId: "ccs-recorded" })],
    panes: [],
    links: [],
    host: HOST,
  })

  expect(rows).toEqual([
    {
      kind: "row",
      name: "feature",
      recorded: "ccs-recorded",
      minted: "-",
      ledger: "-",
      derived: derived(),
      source: "inventory",
      pane: "-",
      verdict: "missing,drifted",
    },
  ])
})

test("a row identified through the ledger shows recorded, ledger and derived separately and resolves", () => {
  const rows = buildIdentityRows({
    agents: [agent({ runtimeSessionId: "ccs-ledger" })],
    panes: [pane()],
    links: [link()],
    host: HOST,
  })

  expect(rows).toEqual([
    {
      kind: "row",
      name: "feature",
      recorded: "ccs-ledger",
      minted: "-",
      ledger: "ccs-ledger",
      derived: derived(),
      source: "ledger",
      pane: "%8",
      verdict: "found,drifted",
    },
  ])
  expect(rows[0]!.derived).not.toBe(rows[0]!.ledger)
})

test("a live unmanaged pane with no inventory row is covered under its own identity", () => {
  const rows = buildIdentityRows({
    agents: [],
    panes: [declaring("ccs-unmanaged", { windowName: "slopenv", paneId: "%12", cwd: "/tmp/worktrees/slopenv" })],
    links: [],
    host: HOST,
  })

  expect(rows).toEqual([
    {
      kind: "pane",
      name: "slopenv",
      recorded: "ccs-unmanaged",
      minted: "-",
      ledger: "-",
      derived: derived("/tmp/worktrees/slopenv"),
      source: "declared",
      pane: "%12",
      verdict: "found,drifted",
    },
  ])
})

test("a live unmanaged Pi pane is covered under its session id", () => {
  const rows = buildIdentityRows({
    agents: [],
    panes: [
      pane({
        windowName: "pi-sol",
        paneId: "%14",
        cwd: "/tmp/worktrees/sol",
        startCommand: '"pi --session-id 3f9a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b "',
      }),
    ],
    links: [],
    host: HOST,
  })

  expect(rows).toEqual([
    {
      kind: "pane",
      name: "pi-sol",
      recorded: "3f9a1c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b",
      minted: "-",
      ledger: "-",
      derived: "-",
      source: "-",
      pane: "%14",
      verdict: "found",
    },
  ])
  expect(summarizeIdentityRows(rows)).toEqual({ total: 1, counts: [["found", 1]] })
})

test("a by-id lookup finds a pane whose identity only the ledger attests", () => {
  // The pane worth looking up is exactly the one that declares nothing, so its
  // `recorded` column is "-" and the id lives in `ledger`. Matching on
  // `recorded` alone returned a definitive false negative for the drifted case
  // and succeeded only for panes that were never broken.
  const attested: IdentityRow = {
    kind: "pane",
    name: "claude-slopenv",
    recorded: "-",
    minted: "ccs-minted",
    ledger: "ccs-attested",
    derived: "ccs-derived",
    source: "ledger",
    pane: "%12",
    verdict: "found",
  }

  expect(rowMatchesRef(attested, "ccs-minted")).toBe(true)
  expect(rowMatchesRef(attested, "ccs-attested")).toBe(true)
  expect(rowMatchesRef(attested, "ccs-derived")).toBe(true)
  expect(rowMatchesRef(attested, "ccs-somebody-else")).toBe(false)
  expect(rowMatchesRef({ ...attested, recorded: "ccs-declared" }, "ccs-declared")).toBe(true)
})
