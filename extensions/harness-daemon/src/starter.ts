import { spawn as nodeSpawn } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFileSync, closeSync, mkdirSync, openSync } from "node:fs"
import { homedir, hostname } from "node:os"
import { dirname, join, resolve } from "node:path"
import type { RuntimeKeySettings } from "@threahq/bot-runtime-client"
import {
  createSessionStarter,
  isSafeSessionFileName,
  lastLogLines,
  starterCommandCapabilities,
  type BotInvocationAvailablePayload,
  type ModelSuggestion,
  type SessionStarter,
  type SessionStarterClient,
  type StartableSession,
  type StarterClock,
} from "@threahq/harness-client"
import { normalizeName, now, spawnCommandLine } from "./cli"
import { resolveManagedAgentPane, type ManagedAgentPane } from "./discovery"
import { inventoryPath, newAgentId, readInventory, upsertAgent } from "./inventory"
import { runtimeDefinition } from "./runtimes"
import { output } from "./shell"
import {
  claudeSessionKeySettings,
  harnessdBun,
  harnessdEntrypoint,
  readThreaChannelConfig,
  requireThreadSessionTarget,
} from "./spawners"
import { sessionStarterClient, type ThreaTarget } from "./threa-http"
import { capturePane } from "./tmux"
import type { ManagedAgent, RuntimeKind, ThreaChannelConfig } from "./types"

export function scratchRoot(): string {
  return resolve(process.env.THREA_HARNESSD_SCRATCH_ROOT || join(homedir(), ".threa", "scratch"))
}

export function starterInstanceId(runtimeKind: string, host = hostname()): string {
  return `hds-${createHash("sha256").update(`harnessd-starter:${host}:${runtimeKind}`).digest("hex").slice(0, 16)}`
}

const SESSION_SUFFIX_CHARS = 10

export function startedSessionName(session: StartableSession, runtime: RuntimeKind): string {
  const title = session.displayName ?? ""
  const label = normalizeName(/[a-z0-9]/i.test(title) ? title : `scratch ${runtime}`)
    .slice(0, 40)
    .replace(/-+$/, "")
  return `${label}-${session.runtimeSessionId.slice(-SESSION_SUFFIX_CHARS).toLowerCase()}`
}

export function startLogPath(runtimeSessionId: string): string {
  return join(dirname(inventoryPath()), "starts", `${runtimeSessionId}.log`)
}

export function launchDetached(args: string[], logPath: string, onFailure: () => void): void {
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 })
  const logFd = openSync(logPath, "a", 0o600)
  try {
    const child = nodeSpawn(harnessdBun(), args, { detached: true, stdio: ["ignore", logFd, logFd] })
    child.on("error", (error) => {
      try {
        appendFileSync(logPath, `harnessd: launching the session failed: ${error.message}\n`)
      } catch {}
      onFailure()
    })
    child.on("exit", (code) => {
      if (code !== 0) onFailure()
    })
    child.unref()
  } finally {
    closeSync(logFd)
  }
}

const FAILURE_LOG_LINES = 30

export interface StarterRuntime {
  runtime: RuntimeKind
  runtimeKind: "claude-code-channel" | "pi-local"
  target: ThreaTarget
}

export function starterRuntimes(
  claudeConfig: ThreaChannelConfig,
  piConfig: ThreaChannelConfig,
  log: (message: string) => void
): StarterRuntime[] {
  const runtimes: StarterRuntime[] = []
  if (claudeConfig.apiKey) {
    runtimes.push({
      runtime: "claude",
      runtimeKind: "claude-code-channel",
      target: requireThreadSessionTarget(claudeConfig, "start Claude Code sessions"),
    })
  }
  if (piConfig.apiKey && piConfig.apiKey === claudeConfig.apiKey) {
    log("harnessd: Claude Code and Pi share one Threa bot key; only Claude Code is offered to start sessions")
  } else if (piConfig.apiKey) {
    runtimes.push({
      runtime: "pi",
      runtimeKind: "pi-local",
      target: requireThreadSessionTarget(piConfig, "start Pi sessions"),
    })
  }
  return runtimes
}

export interface HarnessStarterDeps {
  client: (target: ThreaTarget) => SessionStarterClient
  launch: (args: string[], logPath: string, onFailure: () => void) => void
  resolvePane: (agent: ManagedAgent) => ManagedAgentPane
  capture: (paneId: string) => string
  killWindow: (windowId: string) => void
  models: (runtime: RuntimeKind) => ModelSuggestion[]
  sessionKeys: (runtime: StarterRuntime) => RuntimeKeySettings | undefined
  log: (message: string) => void
  clock?: StarterClock
}

function startedSessionKeys(runtime: StarterRuntime): RuntimeKeySettings | undefined {
  if (runtime.runtime !== "claude") return undefined
  return claudeSessionKeySettings(readThreaChannelConfig(), {
    instanceId: starterInstanceId(runtime.runtimeKind),
    apiKey: runtime.target.apiKey,
  })
}

export function defaultHarnessStarterDeps(): HarnessStarterDeps {
  return {
    client: sessionStarterClient,
    launch: launchDetached,
    models: (runtime) => runtimeDefinition(runtime).models(),
    sessionKeys: startedSessionKeys,
    resolvePane: (agent) => resolveManagedAgentPane(agent),
    capture: (paneId) => capturePane(paneId),
    killWindow: (windowId) => {
      output(["tmux", "kill-window", "-t", windowId], { allowFailure: true })
    },
    log: (message) => console.warn(message),
  }
}

function recordedSession(session: StartableSession): ManagedAgent | undefined {
  return readInventory().find((row) => row.runtimeSessionId === session.runtimeSessionId)
}

const RUNTIME_OWN_CHOICE = "default"

function launchModel(session: StartableSession, runtime: RuntimeKind, offered: ModelSuggestion[]): string | undefined {
  if (!session.model) return undefined
  if (!offered.some((model) => model.value === session.model)) {
    throw new Error(`${runtimeDefinition(runtime).label} does not offer the model ${JSON.stringify(session.model)}`)
  }
  return session.model
}

export function createHarnessStarter(runtime: StarterRuntime, tmux: string, deps: HarnessStarterDeps): SessionStarter {
  const livePane = (agent: ManagedAgent) => {
    const resolved = deps.resolvePane(agent)
    return resolved.status === "found" ? resolved.pane : undefined
  }
  const offeredModels = () => deps.models(runtime.runtime).filter((model) => model.value !== RUNTIME_OWN_CHOICE)
  const sessionKeys = deps.sessionKeys(runtime)
  const failedStarts = new Set<string>()
  const starter = createSessionStarter({
    ...(sessionKeys ? { sessionKeys } : {}),
    client: deps.client(runtime.target),
    instanceId: starterInstanceId(runtime.runtimeKind),
    runtimeKind: runtime.runtimeKind,
    log: deps.log,
    ...(deps.clock ? { clock: deps.clock } : {}),
    capabilities: () => {
      const models = offeredModels()
      if (models.length === 0) return {}
      return {
        modelSuggestions: models,
        ...starterCommandCapabilities(runtimeDefinition(runtime.runtime).thinkingLevels),
      }
    },
    startedAt: (session) => {
      const row = recordedSession(session)
      return row ? Date.parse(row.createdAt) : undefined
    },
    start: (session, startedAt) => {
      if (session.runtimeKind !== runtime.runtimeKind) {
        throw new Error(`Threa asked for a ${session.runtimeKind} session from the ${runtime.runtimeKind} starter`)
      }
      if (!isSafeSessionFileName(session.runtimeSessionId)) {
        throw new Error(`unsafe runtime session id ${JSON.stringify(session.runtimeSessionId)}`)
      }
      const name = startedSessionName(session, runtime.runtime)
      const cwd = join(scratchRoot(), name)
      const command = spawnCommandLine({
        runtime: runtime.runtime,
        name,
        cwd,
        model: launchModel(session, runtime.runtime, offeredModels()),
        tmux,
        linked: {
          instanceId: session.instanceId,
          runtimeSessionId: session.runtimeSessionId,
          rootStreamId: session.rootStreamId,
        },
      })
      const stamp = new Date(startedAt).toISOString()
      upsertAgent({
        id: newAgentId(runtime.runtime),
        name,
        runtime: runtime.runtime,
        status: "starting",
        worktree: cwd,
        tmuxSession: tmux,
        instanceId: session.instanceId,
        runtimeSessionId: session.runtimeSessionId,
        command,
        createdAt: stamp,
        updatedAt: stamp,
      })
      mkdirSync(scratchRoot(), { recursive: true })
      mkdirSync(cwd)
      deps.launch([harnessdEntrypoint(), ...command.slice(1)], startLogPath(session.runtimeSessionId), () => {
        failedStarts.add(session.runtimeSessionId)
        void starter.check()
      })
    },
    startFailed: (session) =>
      failedStarts.has(session.runtimeSessionId) || recordedSession(session)?.status === "error",
    lastErrorLines: (session) => {
      const row = recordedSession(session)
      const pane = row ? livePane(row) : undefined
      const error = row?.status === "error" ? row.lastOutput : undefined
      if (pane) return [deps.capture(pane.paneId).trimEnd(), error].filter(Boolean).join("\n\n")
      return row?.lastOutput || lastLogLines(startLogPath(session.runtimeSessionId), FAILURE_LOG_LINES)
    },
    giveUp: (session) => {
      failedStarts.delete(session.runtimeSessionId)
      const row = recordedSession(session)
      if (!row) return
      const pane = livePane(row)
      if (pane) deps.killWindow(pane.windowId)
      upsertAgent({ ...row, status: "stopped", updatedAt: now() })
    },
  })
  return starter
}

export function createHarnessStarters(
  claudeConfig: ThreaChannelConfig,
  piConfig: ThreaChannelConfig,
  tmux: string,
  deps: HarnessStarterDeps
): SessionStarter[] {
  return starterRuntimes(claudeConfig, piConfig, deps.log).map((runtime) => createHarnessStarter(runtime, tmux, deps))
}

export function routeInvocation(deps: {
  isKnown: (runtimeSessionId: string) => boolean
  wake: (payload: BotInvocationAvailablePayload) => Promise<void>
  listStartable: () => Promise<void>
}): (payload: BotInvocationAvailablePayload) => Promise<void> {
  return (payload) => (deps.isKnown(payload.runtimeSessionId) ? deps.wake(payload) : deps.listStartable())
}
