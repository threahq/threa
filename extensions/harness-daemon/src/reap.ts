import { ARCHIVE_RESTORE_GRACE_MS, WS_BACKSTOP_POLL_MS } from "@threahq/bot-runtime-client"
import { clearHarnessLink, readHarnessLinks, type HarnessLink } from "@threahq/harness-client"
import { existsSync } from "node:fs"
import { pushBranchAndRemoveWorktree } from "./archive-wind-down"
import { liveClaudePidsIn } from "./claude-registry"
import {
  forgetMintedIdentitiesFor,
  identityRecordsFor,
  matchesRuntimeKind,
  profileForWorktree,
  readMintedIdentities,
  type MintedIdentity,
} from "./identity-store"
import { windDownPolicyFor, type Profile, type WindDownPolicy } from "./profiles"
import { runTeardownCommands } from "./worktree"
import {
  attestedRuntimes,
  canonicalOrRaw,
  conflictingAttestations,
  listLocalTmuxPanes,
  parseClaudeChannelLaunch,
  parsePiLaunch,
  resolveManagedAgentPane,
  type LocalTmuxPane,
} from "./discovery"
import { readInventoryReadonly } from "./inventory"
import { processAlive } from "./lock"
import { output } from "./shell"
import { fetchScratchpadArchivedAt, fetchScratchpadStatus, type ScratchpadStatus } from "./resume"
import { suspendPlaceholderNotice } from "./suspend"
import type { ManagedAgent } from "./types"

export const REAP_AFTER_MS = WS_BACKSTOP_POLL_MS + ARCHIVE_RESTORE_GRACE_MS * 2

const KILL_GRACE_MS = 5_000
const KILL_POLL_MS = 100

export type ReapStatus =
  | "reaped"
  | "reaped, worktree left"
  | "would reap"
  | "skipped active"
  | "skipped grace"
  | "skipped worktree missing"
  | "skipped ambiguous"
  | "drained contested record"
  | "skipped occupied"
  | "skipped observer too young"
  | "skipped inaccessible"
  | "skipped unavailable"
  | "skipped teardown failed"

export interface ReapOutcome {
  runtimeSessionId: string
  worktree: string
  status: ReapStatus
  detail?: string
}

export interface ReapDeps {
  observingSinceMs?: number
  links: () => HarnessLink[]
  identities: () => MintedIdentity[]
  suspendedAgents: () => Pick<ManagedAgent, "name" | "runtimeSessionId">[]
  panes: () => LocalTmuxPane[]
  claudeProcessesIn: (worktree: string) => number[]
  canonicalPath: (path: string) => string
  scratchpadStatus: (streamId: string) => Promise<ScratchpadStatus>
  archivedAt: (streamId: string) => Promise<string | undefined>
  pathExists: (path: string) => boolean
  windDown: (
    cwd: string,
    log: (message: string) => void,
    policy: WindDownPolicy
  ) => { pushed: boolean; removed: boolean; reason?: string }
  profileFor: (worktree: string, runtimeKind: string) => Profile
  teardown: (cwd: string, commands: string[]) => { ok: boolean; reason?: string }
  killWindow: (windowId: string) => void
  awaitExit: (pid: number) => Promise<void>
  forgetLink: (runtimeSessionId: string) => void
  forgetIdentities: (worktree: string) => string[]
  now: () => number
  log: (message: string) => void
}

export function defaultReapDeps(target: { baseUrl: string; workspaceId: string; apiKey: string }): ReapDeps {
  return {
    links: readHarnessLinks,
    identities: readMintedIdentities,
    suspendedAgents: () => readInventoryReadonly().filter((agent) => agent.status === "suspended"),
    panes: listLocalTmuxPanes,
    claudeProcessesIn: liveClaudePidsIn,
    canonicalPath: canonicalOrRaw,
    scratchpadStatus: (streamId) => fetchScratchpadStatus({ ...target, streamId }),
    archivedAt: (streamId) => fetchScratchpadArchivedAt({ ...target, streamId }),
    pathExists: existsSync,
    windDown: pushBranchAndRemoveWorktree,
    profileFor: (worktree, runtimeKind) => profileForWorktree(worktree, runtimeKind),
    teardown: runTeardownCommands,
    killWindow: (windowId) => {
      output(["tmux", "kill-window", "-t", windowId], { allowFailure: true })
    },
    awaitExit: async (pid) => {
      for (let waited = 0; waited < KILL_GRACE_MS && processAlive(pid); waited += KILL_POLL_MS) {
        await Bun.sleep(KILL_POLL_MS)
      }
    },
    forgetLink: clearHarnessLink,
    forgetIdentities: forgetMintedIdentitiesFor,
    now: Date.now,
    log: (message) => console.log(`reap\t${message}`),
  }
}

function conflictReason(link: HarnessLink, conflict: string[]): string {
  return `identity evidence for ${link.worktree} disagrees: ${conflict.join(", ")}`
}

function linkRuntimeKind(link: HarnessLink): string {
  return link.runtimeKind === "pi-local" ? "pi-local" : "claude-code-channel"
}

function belongsToOtherKind(pane: LocalTmuxPane, kind: string): boolean {
  return kind === "pi-local"
    ? Boolean(parseClaudeChannelLaunch(pane.startCommand))
    : Boolean(parsePiLaunch(pane.startCommand))
}

function sharedDirectoryClaimants(
  link: HarnessLink,
  panes: LocalTmuxPane[],
  deps: Pick<ReapDeps, "canonicalPath" | "identities">
): string[] {
  const kind = linkRuntimeKind(link)
  const worktree = deps.canonicalPath(link.worktree)
  const records = identityRecordsFor(link.worktree, deps.identities(), deps.canonicalPath).filter(
    (record) => !matchesRuntimeKind(record.runtimeKind, kind)
  )
  const foreignPanes = panes.filter(
    (pane) => deps.canonicalPath(pane.cwd) === worktree && belongsToOtherKind(pane, kind)
  )
  return [
    ...records.map((record) => `${record.runtimeSessionId} (${record.runtimeKind})`),
    ...foreignPanes.map((pane) => `pane ${pane.paneId}`),
  ]
}

type WindowDecision =
  | { kind: "none" }
  | { kind: "drain"; reason: string }
  | { kind: "kill"; pane: LocalTmuxPane }
  | { kind: "refuse"; status: ReapStatus; reason: string }

type WindDownWindow = { kind: "none" } | { kind: "kill"; pane: LocalTmuxPane }

export type WindowDecisionDeps = Pick<
  ReapDeps,
  "links" | "identities" | "suspendedAgents" | "claudeProcessesIn" | "canonicalPath"
>

export type WindDownDeps = Pick<
  ReapDeps,
  | "profileFor"
  | "teardown"
  | "killWindow"
  | "awaitExit"
  | "windDown"
  | "forgetLink"
  | "forgetIdentities"
  | "canonicalPath"
  | "identities"
  | "log"
>

export function decideWindow(link: HarnessLink, panes: LocalTmuxPane[], deps: WindowDecisionDeps): WindowDecision {
  const worktree = deps.canonicalPath(link.worktree)
  const kind = linkRuntimeKind(link)
  const inWorktree = panes.filter((pane) => deps.canonicalPath(pane.cwd) === worktree)
  const occupants = inWorktree.filter((pane) => !belongsToOtherKind(pane, kind))
  const livePids = deps.claudeProcessesIn(link.worktree)
  const foreignClaudePanePids = new Set(
    kind === "pi-local"
      ? inWorktree.filter((pane) => parseClaudeChannelLaunch(pane.startCommand)).map((pane) => pane.panePid)
      : []
  )
  const unaccountedPids = livePids.filter((pid) => !foreignClaudePanePids.has(pid))

  const conflict = conflictingAttestations(
    link.worktree,
    attestedRuntimes(deps.links(), deps.canonicalPath),
    deps.identities(),
    deps.canonicalPath,
    kind
  )

  if (occupants.length === 0) {
    if (unaccountedPids.length === 0) {
      return conflict.length > 0 ? { kind: "drain", reason: conflictReason(link, conflict) } : { kind: "none" }
    }
    return {
      kind: "refuse",
      status: "skipped occupied",
      reason: `Claude is still running in ${link.worktree} with no pane (pid ${unaccountedPids.join(", ")})`,
    }
  }

  if (conflict.length > 0) {
    return { kind: "refuse", status: "skipped ambiguous", reason: conflictReason(link, conflict) }
  }

  const suspended = deps.suspendedAgents().filter((agent) => agent.runtimeSessionId === link.runtimeSessionId)
  if (
    suspended.length === 1 &&
    occupants.length === 1 &&
    occupants[0]!.startCommand.includes(suspendPlaceholderNotice(suspended[0]!))
  ) {
    if (unaccountedPids.length === 0) return { kind: "kill", pane: occupants[0]! }
    return {
      kind: "refuse",
      status: "skipped occupied",
      reason: `${link.worktree} holds a Claude beside this record's suspend placeholder (pid ${unaccountedPids.join(", ")})`,
    }
  }

  const resolved = resolveManagedAgentPane(
    {
      runtime: link.runtimeKind === "pi-local" ? "pi" : "claude",
      runtimeSessionId: link.runtimeSessionId,
      worktree: link.worktree,
    },
    panes,
    undefined,
    undefined,
    deps.links,
    deps.identities,
    deps.canonicalPath
  )
  if (resolved.status === "found" && occupants.length === 1 && resolved.pane.paneId === occupants[0]!.paneId) {
    const strangers = unaccountedPids.filter((pid) => pid !== resolved.pane.panePid)
    if (strangers.length === 0) return { kind: "kill", pane: resolved.pane }
    return {
      kind: "refuse",
      status: "skipped occupied",
      reason: `${link.worktree} also holds a Claude this record's pane does not account for (pid ${strangers.join(", ")})`,
    }
  }
  return {
    kind: "refuse",
    status: resolved.status === "ambiguous" ? "skipped ambiguous" : "skipped occupied",
    reason:
      resolved.status === "ambiguous"
        ? resolved.reason
        : `${link.worktree} is occupied by a session this record does not identify as its own`,
  }
}

export async function reapLink(link: HarnessLink, deps: ReapDeps, dryRun: boolean): Promise<ReapOutcome> {
  const base = { runtimeSessionId: link.runtimeSessionId, worktree: link.worktree }
  const status = await deps.scratchpadStatus(link.rootStreamId)
  if (status === "unavailable") return { ...base, status: "skipped unavailable" }
  if (status === "active") return { ...base, status: "skipped active" }
  if (status === "inaccessible") {
    return { ...base, status: "skipped inaccessible", detail: "cannot read the scratchpad; leaving it alone" }
  }

  let why = "the owning runtime served its grace and asked for the wind-down"
  if (!link.windDownRequestedAt) {
    const archivedAt = await deps.archivedAt(link.rootStreamId)
    const archivedMs = archivedAt ? Date.parse(archivedAt) : Number.NaN
    if (!Number.isFinite(archivedMs)) {
      return { ...base, status: "skipped unavailable", detail: "archived but no readable archivedAt" }
    }
    const age = deps.now() - archivedMs
    if (age < REAP_AFTER_MS) {
      return {
        ...base,
        status: "skipped grace",
        detail: `archived ${Math.round(age / 60_000)}m ago; the owning runtime gets until ${Math.round(REAP_AFTER_MS / 60_000)}m`,
      }
    }
    why = `archived ${Math.round(age / 60_000)}m ago`
  }

  const panes = deps.panes()
  const window = decideWindow(link, panes, deps)
  if (window.kind === "refuse") return { ...base, status: window.status, detail: window.reason }

  if (window.kind === "drain") {
    if (!dryRun) deps.forgetLink(link.runtimeSessionId)
    return { ...base, status: "drained contested record", detail: window.reason }
  }

  if (!deps.pathExists(link.worktree)) {
    if (!dryRun) {
      deps.forgetLink(link.runtimeSessionId)
      retireIdentities(link.worktree, deps)
    }
    return { ...base, status: "skipped worktree missing" }
  }

  if (dryRun) return { ...base, status: "would reap", detail: why }

  const outcome = await windDownLinkedWorktree(link, window, panes, deps)
  if (outcome.refused !== undefined) {
    return { ...base, status: "skipped teardown failed", detail: outcome.refused }
  }
  return {
    ...base,
    status: outcome.removed ? "reaped" : "reaped, worktree left",
    detail: `pushed=${outcome.pushed}${outcome.reason ? ` (${outcome.reason})` : ""}${window.kind === "kill" ? ` window=${window.pane.windowId}` : ""}`,
  }
}

export async function windDownLinkedWorktree(
  link: HarnessLink,
  window: WindDownWindow,
  panes: LocalTmuxPane[],
  deps: WindDownDeps
): Promise<{ removed: boolean; pushed: boolean; reason?: string; refused?: string }> {
  const profile = deps.profileFor(link.worktree, linkRuntimeKind(link))
  const teardown = deps.teardown(link.worktree, profile.teardown)
  if (!teardown.ok) {
    return { removed: false, pushed: false, refused: teardown.reason ?? "teardown failed" }
  }

  if (window.kind === "kill") {
    deps.killWindow(window.pane.windowId)
    await deps.awaitExit(window.pane.panePid)
  }
  const shared = sharedDirectoryClaimants(link, panes, deps)
  if (shared.length > 0) {
    deps.log(`${link.worktree}: shared with ${shared.join(", ")}; leaving the directory and its branch untouched`)
  }
  const report = deps.windDown(
    link.worktree,
    (message) => deps.log(`${link.worktree}: ${message}`),
    shared.length > 0 ? { preserve: "none", reclaim: false } : windDownPolicyFor(profile)
  )
  deps.forgetLink(link.runtimeSessionId)
  if (report.removed) retireIdentities(link.worktree, deps)
  return { removed: report.removed, pushed: report.pushed, reason: report.reason }
}

export function retireIdentities(worktree: string, deps: Pick<ReapDeps, "forgetIdentities" | "log">): void {
  const retired = deps.forgetIdentities(worktree)
  if (retired.length > 0) deps.log(`${worktree}: retired identity ${retired.join(", ")}`)
}

export const OBSERVER_WARMUP_MS = WS_BACKSTOP_POLL_MS + ARCHIVE_RESTORE_GRACE_MS

export async function reapArchivedWorktrees(deps: ReapDeps, dryRun = false): Promise<ReapOutcome[]> {
  const links = deps.links()
  if (links.length === 0) return []
  const warmingUp = deps.observingSinceMs !== undefined && deps.now() - deps.observingSinceMs < OBSERVER_WARMUP_MS
  const outcomes: ReapOutcome[] = []
  for (const link of links) {
    if (warmingUp && !link.windDownRequestedAt) {
      outcomes.push({
        runtimeSessionId: link.runtimeSessionId,
        worktree: link.worktree,
        status: "skipped observer too young",
        detail: "watching since less than one detection window; runtimes get first refusal",
      })
      continue
    }
    try {
      outcomes.push(await reapLink(link, deps, dryRun))
    } catch (error) {
      outcomes.push({
        runtimeSessionId: link.runtimeSessionId,
        worktree: link.worktree,
        status: "skipped unavailable",
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return outcomes
}
