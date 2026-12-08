import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { HarnessLink } from "@threahq/harness-client"
import { attestedRuntimes, resolveRuntimeIdentity, runtimeIdentityFor, type LocalTmuxPane } from "./discovery"
import type { MintedIdentity } from "./identity-store"
import { deriveClaudeRuntimeIdentity } from "./spawners"

const CWD = "/repo/threa.feature"
const HOST = "resolver-test-host"
const raw = (path: string) => path

let root: string
const saved = ["THREA_HARNESSD_IDENTITIES_DIR", "THREA_HARNESS_LINKS_DIR", "THREA_HARNESSD_INVENTORY"].map(
  (name) => [name, process.env[name]] as const
)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harnessd-resolver-"))
  process.env.THREA_HARNESSD_IDENTITIES_DIR = join(root, "identities")
  process.env.THREA_HARNESS_LINKS_DIR = join(root, "links")
  process.env.THREA_HARNESSD_INVENTORY = join(root, "inventory.sqlite")
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

function pane(overrides: Partial<LocalTmuxPane> = {}): LocalTmuxPane {
  return {
    sessionName: "threa-agents",
    windowName: "feature",
    windowId: "@7",
    paneId: "%8",
    panePid: 4242,
    cwd: CWD,
    startCommand:
      "env THREA_INSTANCE_ID=cc-declared THREA_RUNTIME_SESSION_ID=ccs-declared claude --dangerously-load-development-channels server:threa-channel",
    ...overrides,
  }
}

function link(overrides: Partial<HarnessLink> = {}): HarnessLink {
  return {
    runtimeKind: "claude-code-channel",
    runtimeSessionId: "ccs-ledger",
    instanceId: "cc-ledger",
    rootStreamId: "stream_root",
    worktree: CWD,
    pid: 4242,
    updatedAt: "2026-07-29T00:00:00.000Z",
    ...overrides,
  }
}

function identity(overrides: Partial<MintedIdentity> = {}): MintedIdentity {
  return {
    runtimeSessionId: "ccs-minted",
    instanceId: "cc-minted",
    worktree: CWD,
    runtimeKind: "claude-code-channel",
    mintedAt: "2026-07-29T00:00:00.000Z",
    source: "mint",
    ...overrides,
  }
}

function resolve(evidence: Parameters<typeof resolveRuntimeIdentity>[1]) {
  return resolveRuntimeIdentity(CWD, { canonical: raw, ...evidence }, {}, HOST)
}

test("a pane's own declared environment beats every other source", () => {
  expect(
    runtimeIdentityFor({
      cwd: CWD,
      pane: pane(),
      agent: { instanceId: "cc-row", runtimeSessionId: "ccs-row" },
      identities: [identity()],
      attested: attestedRuntimes([link()], raw),
      host: HOST,
      canonical: raw,
    })
  ).toEqual({ instanceId: "cc-declared", runtimeSessionId: "ccs-declared", source: "declared" })
})

test("a minted record beats the ledger for the same directory", () => {
  expect(resolve({ identities: [identity()], attested: attestedRuntimes([link()], raw) })).toEqual({
    instanceId: "cc-minted",
    runtimeSessionId: "ccs-minted",
    source: "minted",
  })
})

test("the ledger beats a stale inventory row", () => {
  // Inventory rows are immutable per launch, so the row is stale by
  // construction the moment anything re-identifies the directory.
  expect(
    resolve({
      identities: [],
      attested: attestedRuntimes([link()], raw),
      inventory: { instanceId: "cc-row", runtimeSessionId: "ccs-row" },
    })
  ).toEqual({ instanceId: "cc-ledger", runtimeSessionId: "ccs-ledger", source: "ledger" })
})

test("derivation is the last rung and is reported as such", () => {
  const derived = deriveClaudeRuntimeIdentity(CWD, {}, HOST)

  expect(resolve({ identities: [], attested: [] })).toEqual({ ...derived, source: "derived" })
})

test("two ledger records naming one worktree fall through instead of picking one", () => {
  const derived = deriveClaudeRuntimeIdentity(CWD, {}, HOST)
  const rivals = attestedRuntimes([link(), link({ runtimeSessionId: "ccs-rival", instanceId: "cc-rival" })], raw)

  expect(resolve({ identities: [], attested: rivals })).toEqual({ ...derived, source: "derived" })
})
