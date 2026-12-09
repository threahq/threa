import { existsSync } from "node:fs"
import { readInventory, upsertAgent } from "./inventory"
import { fetchScratchpadStatus, parseScratchpadUrl, type ScratchpadStatus, probeSuppressed } from "./resume"
import type { ManagedAgent } from "./types"

export type TombstoneDisposition =
  | "tombstoned"
  | "kept worktree present"
  | "kept scratchpad active"
  | "kept scratchpad unreadable"
  | "already tombstoned"
  | "kept probe suppressed"

export interface TombstoneOutcome {
  subject: string
  disposition: TombstoneDisposition
  detail?: string
}

export interface TombstoneDeps {
  inventory: () => ManagedAgent[]
  pathExists: (path: string) => boolean
  scratchpadStatus: (agent: ManagedAgent) => Promise<ScratchpadStatus>
  persist: (agent: ManagedAgent) => void
  now: () => Date
}

export function defaultTombstoneDeps(target: { baseUrl: string; workspaceId: string; apiKey: string }): TombstoneDeps {
  return {
    inventory: readInventory,
    pathExists: existsSync,
    scratchpadStatus: async (agent) => {
      const ref = agent.scratchpadUrl ? parseScratchpadUrl(agent.scratchpadUrl) : undefined
      if (!ref) return "unavailable"
      return fetchScratchpadStatus({
        ...target,
        workspaceId: ref.workspaceId ?? target.workspaceId,
        streamId: ref.streamId,
      })
    },
    persist: upsertAgent,
    now: () => new Date(),
  }
}

async function decide(agent: ManagedAgent, deps: TombstoneDeps, dryRun: boolean): Promise<TombstoneOutcome> {
  if (agent.tombstonedAt) {
    return { subject: agent.id, disposition: "already tombstoned", detail: agent.tombstonedAt }
  }
  if (agent.worktree && deps.pathExists(agent.worktree)) {
    return { subject: agent.id, disposition: "kept worktree present", detail: agent.worktree }
  }
  if (!agent.scratchpadUrl || !parseScratchpadUrl(agent.scratchpadUrl)) {
    return { subject: agent.id, disposition: "kept scratchpad unreadable", detail: "no scratchpad url" }
  }
  const suppressed = probeSuppressed(agent, deps.now().getTime()) ? (agent.probeVerdict ?? "inaccessible") : undefined
  if (suppressed && suppressed !== "archived") {
    return { subject: agent.id, disposition: "kept probe suppressed", detail: agent.probeBackoffUntil }
  }
  const status = suppressed ?? (await deps.scratchpadStatus(agent))
  if (status === "active") return { subject: agent.id, disposition: "kept scratchpad active", detail: agent.name }
  if (status !== "archived") {
    return { subject: agent.id, disposition: "kept scratchpad unreadable", detail: status }
  }
  if (!dryRun) {
    const tombstonedAt = deps.now().toISOString()
    deps.persist({ ...agent, tombstonedAt, updatedAt: tombstonedAt })
  }
  return { subject: agent.id, disposition: "tombstoned", detail: agent.name }
}

export async function tombstoneAbandonedRows(deps: TombstoneDeps, dryRun: boolean): Promise<TombstoneOutcome[]> {
  const outcomes: TombstoneOutcome[] = []
  for (const agent of deps.inventory()) outcomes.push(await decide(agent, deps, dryRun))
  return outcomes
}

export function summarizeTombstones(outcomes: TombstoneOutcome[]): Array<[TombstoneDisposition, number]> {
  const counts = new Map<TombstoneDisposition, number>()
  for (const outcome of outcomes) counts.set(outcome.disposition, (counts.get(outcome.disposition) ?? 0) + 1)
  return [...counts.entries()]
}
