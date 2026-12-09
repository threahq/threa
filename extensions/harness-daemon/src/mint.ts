import { randomBytes } from "node:crypto"
import { readHarnessLinks, type HarnessLink } from "@threahq/harness-client"
import { liveClaudePidsIn } from "./claude-registry"
import {
  attestedRuntimes,
  canonicalOrRaw,
  ledgerIdentity,
  listLocalTmuxPanes,
  parseClaudeChannelLaunch,
  type LocalTmuxPane,
} from "./discovery"
import {
  identityRecordsFor,
  readMintedIdentities,
  writeMintedIdentity,
  type MintedIdentity,
  type WriteMintedIdentityResult,
} from "./identity-store"
import { acquireProcessLock, resumeActiveLockPath } from "./lock"
import { DEFAULT_PROFILE, type Profile } from "./profiles"
import { CLAUDE_INSTANCE_ID_PREFIX, CLAUDE_RUNTIME_SESSION_ID_PREFIX } from "./spawners"

export interface MintRequest {
  worktree: string
  runtimeKind: string
  requireVacant?: boolean
  declared?: { instanceId?: string; runtimeSessionId?: string }
  profile?: Profile
}

export interface MintDeps {
  identities: () => MintedIdentity[]
  links: () => HarnessLink[]
  panes: () => LocalTmuxPane[]
  claudeProcessesIn: (worktree: string) => number[]
  canonicalPath: (path: string) => string
  write: (record: MintedIdentity) => WriteMintedIdentityResult
  newSuffix: () => string
  now: () => Date
  warn: (message: string) => void
}

export type MintOutcome =
  | { status: "minted"; runtimeSessionId: string; instanceId: string; worktree: string }
  | { status: "reused"; runtimeSessionId: string; instanceId: string; worktree: string; source: string }
  | { status: "refused"; reason: string }

export function defaultMintDeps(): MintDeps {
  return {
    identities: readMintedIdentities,
    links: readHarnessLinks,
    panes: listLocalTmuxPanes,
    claudeProcessesIn: liveClaudePidsIn,
    canonicalPath: canonicalOrRaw,
    write: writeMintedIdentity,
    newSuffix: () => randomBytes(8).toString("hex"),
    now: () => new Date(),
    warn: (message) => console.warn(message),
  }
}

export type OccupancyDeps = Pick<MintDeps, "panes" | "claudeProcessesIn" | "canonicalPath" | "warn">

export function occupancyVeto(
  worktree: string,
  deps: OccupancyDeps,
  identifiedSessionIds: Set<string>,
  accountedPids: Set<number> = new Set()
): string | undefined {
  const pids = deps.claudeProcessesIn(worktree).filter((pid) => !accountedPids.has(pid))
  let panes: LocalTmuxPane[] = []
  let panesRead = true
  try {
    panes = deps
      .panes()
      .filter((pane) => deps.canonicalPath(pane.cwd) === worktree)
      .filter((pane) => {
        const launch = parseClaudeChannelLaunch(pane.startCommand)
        if (!launch) return false
        return !launch.runtimeSessionId || !identifiedSessionIds.has(launch.runtimeSessionId)
      })
  } catch {
    panesRead = false
  }
  if (pids.length === 0 && panes.length === 0) {
    if (!panesRead) {
      deps.warn(`harnessd: could not list tmux panes; occupancy of ${worktree} checked by process table only`)
    }
    return undefined
  }
  const parts: string[] = []
  if (!panesRead) parts.push("tmux panes unreadable")
  if (pids.length > 0) parts.push(`pid ${pids.join(", ")}`)
  if (panes.length > 0) parts.push(`pane ${panes.map((pane) => pane.paneId).join(", ")}`)
  return `an unidentified live Claude occupies ${worktree} (${parts.join("; ")})`
}

function ambiguity(kind: string, worktree: string, claimants: Array<{ runtimeSessionId: string }>): string {
  return `${claimants.length} ${kind} name ${worktree}: ${claimants.map((c) => c.runtimeSessionId).join(", ")}`
}

function mintRuntimeIdentityUnlocked(request: MintRequest, deps: MintDeps): MintOutcome {
  const worktree = deps.canonicalPath(request.worktree)

  const records = deps.identities()
  if (request.requireVacant) {
    const occupied = occupancyVeto(worktree, deps, new Set())
    if (occupied) return { status: "refused", reason: occupied }
  }
  const recorded = identityRecordsFor(worktree, records, deps.canonicalPath, request.runtimeKind)
  if (recorded.length === 1) {
    const record = recorded[0]!
    return {
      status: "reused",
      runtimeSessionId: record.runtimeSessionId,
      instanceId: record.instanceId,
      worktree,
      source: "store",
    }
  }
  if (recorded.length > 1) {
    return { status: "refused", reason: ambiguity(`${request.runtimeKind} identity records`, worktree, recorded) }
  }

  const attestedAll = attestedRuntimes(deps.links())
  const attested = request.runtimeKind === "claude-code-channel" ? attestedAll : []
  const claimants = attested.filter((entry) => deps.canonicalPath(entry.worktree) === worktree)
  if (claimants.length > 1) {
    return { status: "refused", reason: ambiguity("harness link records", worktree, claimants) }
  }
  const ledger = ledgerIdentity(worktree, attested)
  if (ledger) {
    return {
      status: "reused",
      runtimeSessionId: ledger.runtimeSessionId,
      instanceId: ledger.instanceId,
      worktree,
      source: "ledger",
    }
  }

  const identified = new Set([
    ...records.map((record) => record.runtimeSessionId),
    ...attestedAll.map((entry) => entry.runtimeSessionId),
  ])
  const veto = occupancyVeto(worktree, deps, identified)
  if (veto) return { status: "refused", reason: veto }

  const suffix = deps.newSuffix()
  const record: MintedIdentity = {
    runtimeSessionId: request.declared?.runtimeSessionId || `${CLAUDE_RUNTIME_SESSION_ID_PREFIX}-${suffix}`,
    instanceId: request.declared?.instanceId || `${CLAUDE_INSTANCE_ID_PREFIX}-${suffix}`,
    worktree,
    runtimeKind: request.runtimeKind,
    mintedAt: deps.now().toISOString(),
    source: "mint",
    profile: request.profile ?? DEFAULT_PROFILE,
  }
  const written = deps.write(record)
  if (written.status === "exists") {
    if (deps.canonicalPath(written.existing.worktree) !== worktree) {
      return {
        status: "refused",
        reason: `${written.existing.runtimeSessionId} is already recorded for ${written.existing.worktree}, not ${worktree}`,
      }
    }
    return {
      status: "reused",
      runtimeSessionId: written.existing.runtimeSessionId,
      instanceId: written.existing.instanceId,
      worktree: written.existing.worktree,
      source: "store",
    }
  }
  if (written.status === "refused") return { status: "refused", reason: written.reason }
  return {
    status: "minted",
    runtimeSessionId: written.record.runtimeSessionId,
    instanceId: written.record.instanceId,
    worktree,
  }
}

export async function mintRuntimeIdentity(
  request: MintRequest,
  deps: MintDeps = defaultMintDeps()
): Promise<MintOutcome> {
  const release = await acquireProcessLock(resumeActiveLockPath())
  try {
    return mintRuntimeIdentityUnlocked(request, deps)
  } finally {
    release()
  }
}
