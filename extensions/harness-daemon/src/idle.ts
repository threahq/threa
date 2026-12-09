import { readFileSync } from "node:fs"
import type { ClaudeNativeSession } from "./claude-registry"
import type { ManagedAgent } from "./types"

export const IDLE_SUSPEND_AFTER_MS = 90 * 60_000

export function idleSuspendEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.THREA_HARNESSD_IDLE_SUSPEND?.trim().toLowerCase()
  if (raw === undefined || raw === "") return true
  return !["0", "off", "false", "no"].includes(raw)
}

const SHELL_SNAPSHOT_MARKER = "/shell-snapshots/snapshot-"

export interface IdleProbeDeps {
  children: (pid: number) => number[]
  cmdline: (pid: number) => string
  now: () => number
}

export function defaultIdleProbeDeps(): IdleProbeDeps {
  return {
    children: (pid) => procChildren(pid),
    cmdline: (pid) => {
      try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8")
      } catch {
        return ""
      }
    },
    now: Date.now,
  }
}

export function procChildren(pid: number, read: (path: string) => string = (p) => readFileSync(p, "utf8")): number[] {
  let raw: string
  try {
    raw = read(`/proc/${pid}/task/${pid}/children`)
  } catch {
    return []
  }
  return raw
    .split(/\s+/)
    .map((entry) => Number(entry))
    .filter((child) => Number.isSafeInteger(child) && child > 0)
}

export type IdleVerdict = { idle: true; idleForMs: number } | { idle: false; reason: string }

export function claudeIdleVerdict(
  session: ClaudeNativeSession,
  deps: IdleProbeDeps,
  thresholdMs = IDLE_SUSPEND_AFTER_MS
): IdleVerdict {
  if (session.status !== "idle") return { idle: false, reason: `runtime is ${session.status}` }
  if (session.statusUpdatedAt === undefined) return { idle: false, reason: "runtime records no idle timestamp" }
  const idleForMs = deps.now() - session.statusUpdatedAt
  if (idleForMs < thresholdMs) return { idle: false, reason: `idle for ${Math.round(idleForMs / 60_000)}m` }
  const job = backgroundShellJob(session.pid, deps)
  if (job !== undefined) return { idle: false, reason: `a Bash job is still running (pid ${job})` }
  return { idle: true, idleForMs }
}

export function backgroundShellJob(pid: number, deps: IdleProbeDeps): number | undefined {
  return deps.children(pid).find((child) => deps.cmdline(child).includes(SHELL_SNAPSHOT_MARKER))
}

export function suspendHeld(agent: ManagedAgent, nowMs: number): boolean {
  if (!agent.suspendHoldUntil) return false
  const until = Date.parse(agent.suspendHoldUntil)
  return Number.isFinite(until) && until > nowMs
}
