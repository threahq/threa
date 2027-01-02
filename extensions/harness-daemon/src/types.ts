import type { SessionPresenceSnapshot } from "@threahq/harness-client"
import type { RuntimeKind } from "./runtimes"

export type { RuntimeKind }
export type ScratchpadStatus = "active" | "archived" | "inaccessible" | "unavailable"
export type ProbeVerdict = Extract<ScratchpadStatus, "archived" | "inaccessible">
export type AgentStatus = "starting" | "online" | "offline" | "stopped" | "suspended" | "error"

export interface ManagedAgent {
  id: string
  name: string
  runtime: RuntimeKind
  status: AgentStatus
  worktree?: string
  branch?: string
  tmuxSession?: string
  tmuxWindow?: string
  tmuxWindowId?: string
  tmuxPaneId?: string
  scratchpadUrl?: string
  instanceId?: string
  runtimeSessionId?: string
  activeStreamId?: string
  command: string[]
  createdAt: string
  updatedAt: string
  lastOutput?: string
  probeFailures?: number
  probeBackoffUntil?: string
  probeVerdict?: ProbeVerdict
  tombstonedAt?: string
  clearPendingAt?: string
  suspendedAt?: string
  heldPresence?: SessionPresenceSnapshot
  suspendHoldUntil?: string
}

export interface RuntimeModelChoice {
  model?: string
  thinking?: string
}

export interface SpawnOptions {
  runtime: RuntimeKind
  name: string
  branch?: string
  base?: string
  repo?: string
  cwd?: string
  profile?: string
  model?: string
  thinking?: string
  tmux?: string
  skipSetup?: boolean
  noRemote?: boolean
  noRegister?: boolean
  noAutoAccept?: boolean
  noYolo?: boolean
  attach?: { rootStreamId: string; anchorId: string }
  linked?: { instanceId: string; runtimeSessionId: string; rootStreamId: string }
  briefFile?: string
  claimFile?: string
}

export interface ResumeOptions {
  tmux?: string
  dryRun?: boolean
  recreateWorktree?: boolean
  respectProbeBackoff?: boolean
  fresh?: boolean
  agentIds?: ReadonlySet<string>
}

export interface SpawnResult {
  worktree: string
  branch: string
  tmuxSession: string
  tmuxWindow: string
  tmuxWindowId: string
  tmuxPaneId: string
  scratchpadUrl?: string
  instanceId?: string
  runtimeSessionId?: string
  activeStreamId?: string
  output: string
}

export interface RunResult {
  stdout: string
  stderr: string
  exitCode: number | null
}

export interface ThreaChannelConfig {
  baseUrl?: string
  workspaceId?: string
  apiKey?: string
  displayName?: string
  defaultLabel?: string
  instanceId?: string
  runtimeSessionId?: string
  keyScope?: string
  keyStore?: string
  keyDir?: string
  bikPath?: string
}
