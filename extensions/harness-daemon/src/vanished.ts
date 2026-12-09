import { readHarnessLinks } from "@threahq/harness-client"
import { hostname } from "node:os"
import { listLocalTmuxPanes, resolveManagedAgentPane, type LocalTmuxPane, type ManagedAgentPane } from "./discovery"
import { readMintedIdentities } from "./identity-store"
import { readInventoryReadonly } from "./inventory"
import { latestAgentsByIdentity } from "./resume"
import { readThreaChannelConfig } from "./spawners"
import type { ManagedAgent } from "./types"

export interface VanishedPaneSweepDeps {
  inventory: () => ManagedAgent[]
  panes: (agents: ManagedAgent[]) => Map<string, ManagedAgentPane>
}

export interface VanishedPaneSweepPass {
  vanished: Array<{ agent: ManagedAgent; lastPane?: LocalTmuxPane }>
  live: Array<{ agent: ManagedAgent; pane: LocalTmuxPane }>
}

export interface VanishedPaneSweep {
  next(): VanishedPaneSweepPass
}

export function defaultVanishedPaneSweepDeps(): VanishedPaneSweepDeps {
  return {
    inventory: readInventoryReadonly,
    panes: (agents) => {
      const panes = listLocalTmuxPanes()
      const config = readThreaChannelConfig()
      const host = hostname()
      const links = readHarnessLinks()
      const identities = readMintedIdentities()
      return new Map(
        agents.map((agent) => [
          agent.id,
          resolveManagedAgentPane(
            agent,
            panes,
            config,
            host,
            () => links,
            () => identities
          ),
        ])
      )
    },
  }
}

export function createVanishedPaneSweep(
  deps: VanishedPaneSweepDeps = defaultVanishedPaneSweepDeps()
): VanishedPaneSweep {
  const present = new Map<string, boolean>()
  const lastPane = new Map<string, LocalTmuxPane>()
  return {
    next() {
      const candidates = latestAgentsByIdentity(deps.inventory()).filter(
        (agent) => agent.status === "online" && Boolean(agent.scratchpadUrl)
      )
      const panes = deps.panes(candidates)
      const pass: VanishedPaneSweepPass = { vanished: [], live: [] }
      const seen = new Set<string>()
      for (const agent of candidates) {
        seen.add(agent.id)
        const resolved = panes.get(agent.id)
        const alive = resolved?.status !== "missing"
        if (present.get(agent.id) === true && !alive) pass.vanished.push({ agent, lastPane: lastPane.get(agent.id) })
        present.set(agent.id, alive)
        if (resolved?.status === "found") {
          lastPane.set(agent.id, resolved.pane)
          pass.live.push({ agent, pane: resolved.pane })
        }
      }
      for (const id of present.keys()) if (!seen.has(id)) present.delete(id)
      for (const id of lastPane.keys()) if (!seen.has(id)) lastPane.delete(id)
      return pass
    },
  }
}
