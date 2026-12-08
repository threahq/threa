import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { HarnessLink } from "@threahq/harness-client"
import { backfillIdentities, type BackfillDeps, type BackfillOutcome } from "./backfill"
import { writeMintedIdentity, type MintedIdentity, type WriteMintedIdentityResult } from "./identity-store"
import type { ManagedAgent } from "./types"

const WORKTREE = "/repo/threa.feature"

let root: string
const previousIdentities = process.env.THREA_HARNESSD_IDENTITIES_DIR
const previousLinks = process.env.THREA_HARNESS_LINKS_DIR
const previousInventory = process.env.THREA_HARNESSD_INVENTORY

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harnessd-backfill-"))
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

function agent(overrides: Partial<ManagedAgent> = {}): ManagedAgent {
  return {
    id: "claude-1",
    name: "feature",
    runtime: "claude",
    status: "online",
    worktree: WORKTREE,
    runtimeSessionId: "ccs-row",
    instanceId: "cc-row",
    command: [],
    createdAt: "2026-07-29T00:00:00.000Z",
    updatedAt: "2026-07-29T00:00:00.000Z",
    ...overrides,
  }
}

function link(overrides: Partial<HarnessLink> = {}): HarnessLink {
  return {
    runtimeKind: "claude-code-channel",
    runtimeSessionId: "ccs-row",
    instanceId: "cc-ledger",
    rootStreamId: "stream_root",
    worktree: WORKTREE,
    pid: 111,
    updatedAt: "2026-07-29T00:00:00.000Z",
    ...overrides,
  }
}

function deps(overrides: Partial<BackfillDeps> = {}): { deps: BackfillDeps; written: MintedIdentity[] } {
  const written: MintedIdentity[] = []
  return {
    written,
    deps: {
      identities: () => [],
      links: () => [],
      panes: () => [],
      inventory: () => [agent()],
      claudeProcessesIn: () => [],
      canonicalPath: (path) => path,
      pathExists: () => true,
      write: (record): WriteMintedIdentityResult => {
        written.push(record)
        return { status: "created", record }
      },
      now: () => new Date("2026-07-29T00:00:00.000Z"),
      log: () => {},
      profileFor: () => undefined,
      ...overrides,
    },
  }
}

function pairs(outcomes: BackfillOutcome[]): Array<{ subject: string; disposition: string }> {
  return outcomes.map(({ subject, disposition }) => ({ subject, disposition }))
}

test("an inventory row corroborated by a link record is recorded", () => {
  const context = deps({ links: () => [link()] })
  const outcomes = backfillIdentities(context.deps, false)

  expect(pairs(outcomes)).toEqual([{ subject: WORKTREE, disposition: "recorded" }])
  expect(context.written).toEqual([
    {
      runtimeSessionId: "ccs-row",
      instanceId: "cc-ledger",
      worktree: WORKTREE,
      runtimeKind: "claude-code-channel",
      mintedAt: "2026-07-29T00:00:00.000Z",
      source: "backfill",
      attestedBy: "ledger",
    },
  ])
})

test("an inventory row nothing else attests is refused as a single source", () => {
  const context = deps()
  const outcomes = backfillIdentities(context.deps, false)

  expect(pairs(outcomes)).toEqual([{ subject: WORKTREE, disposition: "refused single source" }])
  expect(context.written).toEqual([])
})

test("a directory with an unidentified live Claude is refused, not recorded", () => {
  const context = deps({ links: () => [link()], claudeProcessesIn: () => [4242, 4243] })
  const outcomes = backfillIdentities(context.deps, false)

  expect(outcomes).toEqual([
    {
      subject: WORKTREE,
      disposition: "refused occupied",
      detail: `an unidentified live Claude occupies ${WORKTREE} (pid 4242, 4243)`,
    },
  ])
  expect(context.written).toEqual([])
})

test("sources that disagree on one worktree are refused, never merged", () => {
  const context = deps({ links: () => [link({ runtimeSessionId: "ccs-ledger" })] })
  const outcomes = backfillIdentities(context.deps, false)

  expect(outcomes).toEqual([
    {
      subject: WORKTREE,
      disposition: "refused conflicting",
      detail: `sources disagree on ${WORKTREE}: ccs-ledger, ccs-row`,
    },
  ])
  expect(context.written).toEqual([])
})

test("a row whose worktree no longer exists is refused, not recorded", () => {
  const context = deps({ links: () => [link()], pathExists: () => false })
  const outcomes = backfillIdentities(context.deps, false)

  expect(pairs(outcomes)).toEqual([{ subject: WORKTREE, disposition: "refused worktree missing" }])
  expect(context.written).toEqual([])
})

test("a dry run reports the same dispositions and writes nothing", () => {
  // Both passes run against the REAL store, in separate directories, over two
  // subjects whose evidence resolves to ONE id. A stubbed `write` cannot catch
  // this: with nothing persisted, the wet run's later subjects see exactly the
  // store the dry run sees, so the equality holds for any divergence.
  const two = {
    inventory: () => [agent(), agent({ id: "claude-2", name: "other", worktree: "/repo/threa.other" })],
    links: () => [link(), link({ worktree: "/repo/threa.other" })],
    pathExists: () => true,
  }
  const wetDir = join(root, "wet")
  const dryDir = join(root, "dry")

  process.env.THREA_HARNESSD_IDENTITIES_DIR = wetDir
  const wet = backfillIdentities({ ...deps(two).deps, write: writeMintedIdentity }, false)
  process.env.THREA_HARNESSD_IDENTITIES_DIR = dryDir
  const preview = backfillIdentities({ ...deps(two).deps, write: writeMintedIdentity }, true)

  expect(preview).toEqual(wet)
  expect(wet.map((outcome) => outcome.disposition)).toEqual(["recorded", "refused conflicting"])
  expect(existsSync(dryDir)).toBe(false)
})

test("the backfill never writes a harness link record", () => {
  const linksDir = process.env.THREA_HARNESS_LINKS_DIR!
  mkdirSync(linksDir, { recursive: true })
  const before = readdirSync(linksDir)

  const outcomes = backfillIdentities(deps({ links: () => [link()], write: writeMintedIdentity }).deps, false)

  expect(pairs(outcomes)).toEqual([{ subject: WORKTREE, disposition: "recorded" }])
  expect(readdirSync(linksDir)).toEqual(before)
})
