import { readSessionPresence, writeSessionWakeNote, type SessionPresenceSnapshot } from "@threahq/harness-client"
import { defaultClaudeDiskDeps, findLiveClaudeSessions, type ClaudeNativeSession } from "./claude-registry"
import { resolveManagedAgentPane, type ManagedAgentPane } from "./discovery"
import { claudeIdleVerdict, defaultIdleProbeDeps, suspendHeld, type IdleProbeDeps } from "./idle"
import { upsertAgent } from "./inventory"
import { output, shellQuote } from "./shell"
import { respawnPane } from "./tmux"
import type { ManagedAgent } from "./types"

export function suspendPlaceholderCommand(agent: Pick<ManagedAgent, "name">): string {
  return `printf '%s\\n' ${shellQuote(suspendPlaceholderNotice(agent))}; exec sleep 2147483647`
}

export function suspendPlaceholderNotice(agent: Pick<ManagedAgent, "name">): string {
  return `harnessd: ${agent.name} is suspended (idle). The next message on its scratchpad resumes it.`
}

export type SuspendStatus = "suspended" | "would suspend" | "skipped"

export interface SuspendOutcome {
  status: SuspendStatus
  detail: string
}

export interface SuspendDeps {
  pane: (agent: ManagedAgent) => ManagedAgentPane
  sessions: (worktree: string) => ClaudeNativeSession[]
  probe: IdleProbeDeps
  respawn: (paneId: string, cwd: string, command: string) => void
  readPresence: (runtimeSessionId: string) => SessionPresenceSnapshot | undefined
  killWindow: (windowId: string) => void
  persist: (agent: ManagedAgent) => void
  writeWakeNote: (note: { runtimeSessionId: string; suspendedAt: string; wokeAt: string }) => void
  now: () => number
}

export function defaultSuspendDeps(): SuspendDeps {
  const disk = defaultClaudeDiskDeps()
  return {
    pane: (agent) => resolveManagedAgentPane(agent),
    sessions: (worktree) => findLiveClaudeSessions(worktree, disk),
    probe: defaultIdleProbeDeps(),
    respawn: respawnPane,
    readPresence: readSessionPresence,
    killWindow: (windowId) => {
      output(["tmux", "kill-window", "-t", windowId], { allowFailure: true })
    },
    persist: upsertAgent,
    writeWakeNote: writeSessionWakeNote,
    now: Date.now,
  }
}

export function suspendAgent(
  agent: ManagedAgent,
  deps: SuspendDeps,
  options: { thresholdMs: number; dryRun?: boolean }
): SuspendOutcome {
  if (agent.runtime !== "claude") return { status: "skipped", detail: `${agent.runtime} sessions are not suspendable` }
  if (agent.status === "suspended") return { status: "skipped", detail: "already suspended" }
  if (agent.status === "stopped") return { status: "skipped", detail: "stopped" }
  if (!agent.worktree) return { status: "skipped", detail: "no worktree recorded" }
  if (suspendHeld(agent, deps.now())) return { status: "skipped", detail: `held until ${agent.suspendHoldUntil}` }

  const pane = deps.pane(agent)
  if (pane.status !== "found") {
    return { status: "skipped", detail: pane.status === "ambiguous" ? pane.reason : "no pane of its own" }
  }
  const verdict = readIdle(agent.worktree, deps, options.thresholdMs)
  if (!verdict.idle) return { status: "skipped", detail: verdict.reason }
  if (options.dryRun) return { status: "would suspend", detail: `idle ${Math.round(verdict.idleForMs / 60_000)}m` }

  const suspendedAt = new Date(deps.now()).toISOString()
  const heldPresence = agent.runtimeSessionId ? deps.readPresence(agent.runtimeSessionId) : undefined
  deps.persist({ ...agent, status: "suspended", suspendedAt, heldPresence, updatedAt: suspendedAt })
  const recheck = readIdle(agent.worktree, deps, options.thresholdMs)
  if (!recheck.idle) {
    const rolledBackAt = new Date(deps.now()).toISOString()
    deps.persist({
      ...agent,
      status: "online",
      suspendedAt: undefined,
      heldPresence: undefined,
      updatedAt: rolledBackAt,
    })
    return { status: "skipped", detail: `took work up while winding down: ${recheck.reason}` }
  }
  deps.respawn(pane.pane.paneId, agent.worktree, suspendPlaceholderCommand(agent))
  return { status: "suspended", detail: `idle ${Math.round(verdict.idleForMs / 60_000)}m` }
}

function readIdle(
  worktree: string,
  deps: SuspendDeps,
  thresholdMs: number
): { idle: true; idleForMs: number } | { idle: false; reason: string } {
  const sessions = deps.sessions(worktree)
  if (sessions.length === 0) return { idle: false, reason: "no live Claude session in the worktree" }
  if (sessions.length > 1) return { idle: false, reason: `${sessions.length} live Claude sessions in the worktree` }
  return claudeIdleVerdict(sessions[0]!, deps.probe, thresholdMs)
}

export function wakeAgent(agent: ManagedAgent, deps: SuspendDeps): ManagedAgent {
  const wokeAt = new Date(deps.now()).toISOString()
  if (agent.runtimeSessionId && agent.suspendedAt) {
    deps.writeWakeNote({ runtimeSessionId: agent.runtimeSessionId, suspendedAt: agent.suspendedAt, wokeAt })
  }
  const woken: ManagedAgent = {
    ...agent,
    status: "online",
    suspendedAt: undefined,
    heldPresence: undefined,
    updatedAt: wokeAt,
  }
  deps.persist(woken)
  if (agent.tmuxWindowId) deps.killWindow(agent.tmuxWindowId)
  return woken
}
