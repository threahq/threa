import { randomUUID } from "node:crypto"
import {
  BotSupervisorTransport,
  readHarnessLinks,
  type BotInvocationAvailablePayload,
  type BotSessionRestoredPayload,
  type HarnessLink,
} from "@threahq/harness-client"
import { existsSync } from "node:fs"
import { basename } from "node:path"
import { backfillIdentities, defaultBackfillDeps, summarizeBackfill, type BackfillOutcome } from "./backfill"
import { installBootResume } from "./boot"
import { acceptClaudeBootPrompts, blockedPromptSummary, classifyClaudePane } from "./claude-boot"
import { liveClaudePidsIn } from "./claude-registry"
import { defaultRepo, inferBranch, normalizeName, now } from "./cli"
import {
  findLocalClaudeChannelPane,
  listLocalTmuxPanes,
  resolveManagedAgentPane,
  type LocalTmuxPane,
  type ManagedAgentPane,
  type ResolvedRuntimeIdentity,
} from "./discovery"
import { profileForWorktree } from "./identity-store"
import { die } from "./errors"
import { identityConsistency, identityVerdict } from "./identity"
import {
  findAgent,
  findAgentOrUndefined,
  inventoryPath,
  readInventory,
  readInventoryReadonly,
  upsertAgent,
} from "./inventory"
import { acquireProcessLock, RECONCILE_LOCK_WAIT_MS, resumeActiveLockPath } from "./lock"
import { IDLE_SUSPEND_AFTER_MS, idleSuspendEnabled } from "./idle"
import { createHeldPresence } from "./held-presence"
import { defaultSuspendDeps, suspendAgent, wakeAgent, type SuspendDeps, type SuspendOutcome } from "./suspend"
import { defaultSupervisedDoneDeps, supervisedDone } from "./supervised-done"
import { inspectProfiles, DEFAULT_PROFILE } from "./profiles"
import { commandExists, output } from "./shell"
import { resolveRuntimeBinary, SPAWN_RUNTIMES } from "./runtimes"
import {
  RuntimeSpawnError,
  claudeAgentIdentity,
  configuredThreaBaseUrl,
  deriveClaudeRuntimeIdentity,
  readPiRemoteConfig,
  readPiRemoteSession,
  readThreaChannelConfig,
  requireThreadSessionTarget,
  spawnerFor,
  type PiRemoteConfig,
  type PiRemoteSession,
} from "./spawners"
import {
  fetchScratchpadStatus,
  latestAgentsByIdentity,
  parseScratchpadUrl,
  preflightRuntimeSession,
  probeSuppressed,
  recordedNoYolo,
  withProbeBackoff,
  withoutProbeBackoff,
  type RuntimePreflightResult,
  type ScratchpadStatus,
} from "./resume"
import type { ThreaTarget } from "./threa-http"
import { attachedTmuxSession, capturePane, ensureTmuxSession, sendKeys } from "./tmux"
import type { ManagedAgent, ResumeOptions, SpawnOptions, SpawnResult, ThreaChannelConfig } from "./types"
import { createVanishedPaneSweep } from "./vanished"
import {
  createBriefQueue,
  createOomKillWatch,
  matchOomKills,
  panePidOfScope,
  postScratchpadNotice,
  readRecentOomKills,
  scopeOfPid,
  typeBrief,
  type OomKill,
} from "./oom"
import { defaultReapDeps, reapArchivedWorktrees } from "./reap"
import { defaultTombstoneDeps, summarizeTombstones, tombstoneAbandonedRows, type TombstoneOutcome } from "./tombstone"
import { restorableWorktreeSource, restoreManagedWorktree } from "./worktree"
import { createSourceChangeWatch } from "./source-version"
import { formatWakeFailureNotice, wakeFailureDetail } from "./wake"
import { runWatchLoop, unavailableBackoffMs, uniqueSupervisorTargets, watchIntervalMs } from "./watch"

export function restoredSessionMatches(
  candidate: { rootStreamId: string; instanceId?: string; runtimeSessionId?: string },
  target: BotSessionRestoredPayload
): boolean {
  return (
    candidate.rootStreamId === target.rootStreamId &&
    candidate.instanceId === target.instanceId &&
    candidate.runtimeSessionId === target.runtimeSessionId
  )
}

function spawnCommand(options: SpawnOptions): string[] {
  const command = ["threa-harnessd", "spawn", options.runtime, "--name", options.name]
  if (options.branch) command.push("--branch", options.branch)
  if (options.base) command.push("--base", options.base)
  if (options.repo) command.push("--repo", options.repo)
  if (options.cwd) command.push("--cwd", options.cwd)
  if (options.profile) command.push("--profile", options.profile)
  if (options.model) command.push("--model", options.model)
  if (options.thinking) command.push("--thinking", options.thinking)
  if (options.tmux) command.push("--tmux", options.tmux)
  if (options.skipSetup) command.push("--skip-setup")
  if (options.noRemote) command.push("--no-remote")
  if (options.noRegister) command.push("--no-register")
  if (options.noAutoAccept) command.push("--no-auto-accept")
  if (options.noYolo) command.push("--no-yolo")
  return command
}

export async function spawnAgent(options: SpawnOptions): Promise<SpawnResult> {
  const command = spawnCommand(options)
  const id = `${options.runtime}-${Date.now()}-${randomUUID().slice(0, 8)}`
  const createdAt = now()
  const agent = {
    id,
    name: options.name,
    runtime: options.runtime,
    status: "starting" as const,
    branch: options.branch,
    tmuxSession: options.tmux,
    command,
    createdAt,
    updatedAt: createdAt,
  }
  upsertAgent(agent)

  const spawner = spawnerFor(options.runtime)
  try {
    const result = await spawner.spawn(options)
    upsertAgent({
      ...agent,
      worktree: result.worktree,
      branch: result.branch,
      tmuxSession: result.tmuxSession,
      tmuxWindow: result.tmuxWindow,
      tmuxWindowId: result.tmuxWindowId,
      tmuxPaneId: result.tmuxPaneId,
      scratchpadUrl: result.scratchpadUrl,
      instanceId: result.instanceId,
      runtimeSessionId: result.runtimeSessionId,
      activeStreamId: result.activeStreamId,
      status: "online",
      updatedAt: now(),
      lastOutput: result.output.slice(-4000),
    })
    if (result.output) process.stdout.write(result.output)
    console.log(`harnessd: recorded ${id}`)
    return result
  } catch (error) {
    const { output: _output, ...partial } = error instanceof RuntimeSpawnError ? error.partial : {}
    upsertAgent({
      ...agent,
      ...partial,
      status: "error",
      updatedAt: now(),
      lastOutput: String(error).slice(-4000),
    })
    throw error
  }
}

/** The first Threa target the local configs and environment agree on, for a pass that must talk to the server. */
export function threaTarget(purpose: string): ThreaTarget {
  const targetFor = (config: { baseUrl?: string; workspaceId?: string; apiKey?: string }) => {
    const workspaceId = process.env.THREA_WORKSPACE_ID || config.workspaceId
    const apiKey = process.env.THREA_API_KEY || config.apiKey
    if (!workspaceId || !apiKey) return undefined
    return { baseUrl: configuredThreaBaseUrl(config), workspaceId, apiKey }
  }
  const [target] = uniqueSupervisorTargets([targetFor(readThreaChannelConfig()), targetFor(readPiRemoteConfig())])
  if (!target) throw new Error(`harnessd: no Threa credentials found for ${purpose}`)
  return target
}

function runtimeLifecycleTarget(config: ThreaChannelConfig): ThreaTarget | undefined {
  const workspaceId = process.env.THREA_WORKSPACE_ID || config.workspaceId
  const apiKey = process.env.THREA_API_KEY || config.apiKey
  if (!workspaceId || !apiKey) return undefined
  return { baseUrl: configuredThreaBaseUrl(config), workspaceId, apiKey }
}

export function runtimeSupervisorTargets(
  claudeConfig: ThreaChannelConfig = readThreaChannelConfig(),
  piConfig: PiRemoteConfig = readPiRemoteConfig()
): ThreaTarget[] {
  const configs = [claudeConfig, piConfig]
  const configured = uniqueSupervisorTargets(
    configs.map((config) =>
      config.apiKey ? requireThreadSessionTarget(config, "supervise the configured runtime") : undefined
    )
  )
  if (!process.env.THREA_API_KEY) return configured

  const ambient = uniqueSupervisorTargets(configs.map((config) => runtimeLifecycleTarget(config)))
  if (ambient.length > 1) {
    throw new Error("harnessd: ambient Threa credentials match multiple runtime targets")
  }
  return uniqueSupervisorTargets([...configured, ...ambient])
}

/** Long enough for an ordinary revive or reap to finish, short enough that a wedged holder cannot delay startup. */
export const STARTUP_LOCK_WAIT_MS = 30_000

export interface StartupReconciliationDeps {
  backfill: () => BackfillOutcome[]
  /** Runs after the backfill on the same pass: the backfill records identity, tombstoning uses it. */
  tombstone: () => Promise<TombstoneOutcome[]>
  /** Resolves to the release. A dry run resolves to a no-op, as every other dry-run path does. */
  lock: () => Promise<() => void>
  sweep: () => void | Promise<void>
  log: (message: string) => void
}

export function defaultStartupReconciliationDeps(
  sweep: () => void | Promise<void>,
  dryRun: boolean,
  lockWaitMs = STARTUP_LOCK_WAIT_MS
): StartupReconciliationDeps {
  return {
    backfill: () => backfillIdentities(defaultBackfillDeps(), dryRun),
    tombstone: () => tombstoneAbandonedRows(defaultTombstoneDeps(threaTarget("the tombstone pass")), dryRun),
    // Bounded: the default deadline is ten minutes, and until this resolves no
    // transport exists and no reap runs. The backfill is an optimisation of what
    // the resolver already computes, so losing a pass costs nothing — the next
    // restart runs it again.
    lock: async () => (dryRun ? () => {} : await acquireProcessLock(resumeActiveLockPath(), { timeoutMs: lockWaitMs })),
    sweep,
    log: (message) => console.warn(message),
  }
}

/**
 * Record the identities the stores already agree on, then sweep.
 *
 * The lock is released before the sweep: `acquireProcessLock` is not reentrant —
 * a lock file naming the current pid is neither stolen nor rejected, it is
 * waited on until the 10-minute timeout — and the sweep takes the same lock.
 *
 * A failing backfill is logged and the sweep still runs: the backfill is an
 * optimisation of what the resolver already computes, never a precondition for
 * reviving a session.
 */
export async function startupReconciliation(deps: StartupReconciliationDeps): Promise<void> {
  let release: (() => void) | undefined
  try {
    // Inside the try: a lock whose holder is alive is neither stolen nor
    // rejected, it is waited on and then throws, and this runs on a path whose
    // failure must not stop the daemon starting.
    release = await deps.lock()
    const outcomes = deps.backfill()
    const counts = summarizeBackfill(outcomes)
      .map(([disposition, count]) => `${count} ${disposition}`)
      .join(", ")
    deps.log(`harnessd: identity backfill: ${outcomes.length} subject(s)${counts ? `, ${counts}` : ""}`)
  } catch (error) {
    deps.log(`harnessd: identity backfill failed: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    release?.()
  }

  await deps.sweep()

  // AFTER the sweep, deliberately. Tombstoning is the only half that talks to
  // the network — one request per worktree-gone row, serially — and nothing the
  // sweep does depends on its result, since a row a tombstone could retire is
  // already refused by the revive path's own status gate. Ahead of the sweep it
  // delayed every boot revival by the length of that round trip.
  try {
    const release = await deps.lock()
    try {
      const tombstones = await deps.tombstone()
      const counts = summarizeTombstones(tombstones)
        .map(([disposition, count]) => `${count} ${disposition}`)
        .join(", ")
      deps.log(`harnessd: tombstone: ${tombstones.length} row(s)${counts ? `, ${counts}` : ""}`)
    } finally {
      release()
    }
  } catch (error) {
    deps.log(`harnessd: tombstone pass failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export async function backfillIdentitiesCommand(options: { dryRun: boolean }): Promise<void> {
  // Same lock as the revive and reap passes, and skipped for a dry run exactly
  // as they skip it: unlocked, the reaper can retire an identity while this pass
  // is recording it.
  const release = options.dryRun ? () => {} : await acquireProcessLock(resumeActiveLockPath())
  let outcomes
  try {
    outcomes = backfillIdentities(defaultBackfillDeps(), options.dryRun)
  } finally {
    release()
  }
  for (const outcome of outcomes) {
    console.log(`${outcome.disposition}\t${outcome.subject}${outcome.detail ? `\t${outcome.detail}` : ""}`)
  }
  const counts = summarizeBackfill(outcomes)
    .map(([disposition, count]) => `${count} ${disposition}`)
    .join(", ")
  console.log(`harnessd: ${outcomes.length} subject${outcomes.length === 1 ? "" : "s"}${counts ? `, ${counts}` : ""}`)
}

export async function tombstoneCommand(options: { dryRun: boolean }): Promise<void> {
  const deps = defaultTombstoneDeps(threaTarget("the tombstone pass"))
  // Same lock as the revive, reap and backfill passes, and skipped for a dry run
  // exactly as they skip it.
  const release = options.dryRun ? () => {} : await acquireProcessLock(resumeActiveLockPath())
  let outcomes
  try {
    outcomes = await tombstoneAbandonedRows(deps, options.dryRun)
  } finally {
    release()
  }
  for (const outcome of outcomes) {
    console.log(`${outcome.disposition}\t${outcome.subject}${outcome.detail ? `\t${outcome.detail}` : ""}`)
  }
  const counts = summarizeTombstones(outcomes)
    .map(([disposition, count]) => `${count} ${disposition}`)
    .join(", ")
  console.log(`harnessd: ${outcomes.length} row${outcomes.length === 1 ? "" : "s"}${counts ? `, ${counts}` : ""}`)
}

export async function watchUnarchived(options: ResumeOptions): Promise<void> {
  const watchStartedAtMs = Date.now()
  const session = options.tmux ?? "threa-agents"
  const reconnectIntervalMs = watchIntervalMs()
  const claudeConfig = readThreaChannelConfig()
  const piConfig = readPiRemoteConfig()
  const targets = runtimeSupervisorTargets(claudeConfig, piConfig)
  if (targets.length === 0) throw new Error("harnessd: no Threa credentials found for the supervisor socket")

  // Taken before any work: startup reconciliation can run for minutes, and a
  // tree that moves during it must read as changed, not as the baseline.
  const sourceChanged = createSourceChangeWatch()

  let reconcileChain = Promise.resolve()
  let unavailablePasses = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const scheduleUnavailableRetry = (): void => {
    unavailablePasses += 1
    const delayMs = unavailableBackoffMs(reconnectIntervalMs, unavailablePasses)
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      reconcile()
    }, delayMs)
    console.warn(`harnessd: reconciliation unavailable; retrying in ${delayMs}ms`)
  }

  // A kill the kernel logged in a managed pane is told to the runtime as one
  // typed line, and to the scratchpad as a notice; `createBriefQueue` holds
  // the brief until a verified live pane takes it.
  const oomWindowMs = reconnectIntervalMs * 3
  const oomKills = createOomKillWatch({
    read: () => readRecentOomKills(Math.ceil(oomWindowMs / 1000)),
    windowMs: oomWindowMs,
  })
  // One path to a managed session's scratchpad, so every notice harnessd posts
  // about it credentials a thread-attached runtime the same way.
  const postAgentNotice = async (agent: ManagedAgent, purpose: string, content: string): Promise<boolean> => {
    const scratchpad = agent.scratchpadUrl ? parseScratchpadUrl(agent.scratchpadUrl) : undefined
    const runtimeConfig = agent.runtime === "pi" ? piConfig : claudeConfig
    const credentials =
      agent.activeStreamId && agent.activeStreamId !== scratchpad?.streamId
        ? requireThreadSessionTarget(runtimeConfig, `post ${purpose} for the attached runtime`)
        : runtimeLifecycleTarget(runtimeConfig)
    if (!scratchpad || !credentials) return false
    return await postScratchpadNotice({
      ...credentials,
      workspaceId: scratchpad.workspaceId || credentials.workspaceId,
      streamId: scratchpad.streamId,
      content,
    }).then(
      () => true,
      (error) => {
        console.warn(
          `harnessd: ${purpose} for ${agent.name} failed: ${error instanceof Error ? error.message : String(error)}`
        )
        return false
      }
    )
  }

  const briefs = createBriefQueue({
    type: typeBrief,
    dryRun: Boolean(options.dryRun),
    log: console.log,
    notify: async (agent, content) => {
      await postAgentNotice(agent, "an OOM notice", content)
    },
  })

  // Returns the chain, not void: `startupReconciliation` runs the tombstone pass
  // after the sweep specifically so it does not hold the lock while boot revival
  // waits, and a fire-and-forget sweep would put them back in a race for it.
  const reconcile = (target?: BotSessionRestoredPayload): Promise<void> => {
    reconcileChain = reconcileChain
      .then(async () => {
        if (!options.dryRun) ensureTmuxSession(session, true)
        // Unarchive/boot revival restores pruned worktrees: unarchiving on Threa
        // is an explicit revive request. Manual `up` requires --recreate-worktree.
        const { unavailable } = await resumeActive(
          { ...options, tmux: session, recreateWorktree: true, respectProbeBackoff: true },
          target
        )
        // Reap on the untargeted sweep only: a restore event means a specific
        // scratchpad just came BACK, which is the opposite of reapable.
        if (!target && !options.dryRun) {
          await reapArchived({ observingSinceMs: watchStartedAtMs }).catch((error) =>
            console.warn(`harnessd: reap pass failed: ${error instanceof Error ? error.message : String(error)}`)
          )
        }
        if (!unavailable) {
          // A targeted restore event must not cancel an outstanding full
          // reconnect catch-up: another dormant runtime may still need it.
          if (!target) {
            unavailablePasses = 0
            if (retryTimer) clearTimeout(retryTimer)
            retryTimer = undefined
          }
          return
        }
        scheduleUnavailableRetry()
      })
      .catch((error) => {
        console.error(`harnessd: reconciliation failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    return reconcileChain
  }

  // A runtime that dies between passes has no event of its own: the sweep
  // notices the pane going missing and revives that row alone. Chained behind
  // any reconcile in flight so two passes never race for the same window. The
  // sweep reports a disappearance once, so an unreachable Threa hands the row
  // to the same backoff retry the full pass uses instead of dropping it.
  const reviveVanished = (agents: ManagedAgent[]): Promise<void> => {
    reconcileChain = reconcileChain
      .then(async () => {
        for (const agent of agents) {
          console.log(`harnessd: pane vanished for ${agent.name} (${agent.tmuxPaneId ?? "no pane recorded"}); reviving`)
        }
        if (!options.dryRun) ensureTmuxSession(session, true)
        const { unavailable } = await resumeActive({
          ...options,
          tmux: session,
          agentIds: new Set(agents.map((agent) => agent.id)),
        })
        if (unavailable) scheduleUnavailableRetry()
      })
      .catch((error) => {
        console.error(
          `harnessd: vanished-pane revival failed: ${error instanceof Error ? error.message : String(error)}`
        )
      })
    return reconcileChain
  }

  // A suspended session is the one runtime that cannot hear its own turn
  // arrive: harnessd killed it. The supervisor socket carries the invocation
  // for it, and the revival that follows is the ordinary one, so a wake and a
  // crash recovery differ only in who noticed.
  const suspendDeps = defaultSuspendDeps()
  const notifiedWakeFailures = new Set<string>()
  const wake = (payload: BotInvocationAvailablePayload): Promise<void> => {
    reconcileChain = reconcileChain
      .then(async () => {
        if (options.dryRun) return
        const suspended = readInventory().find(
          (row) => row.status === "suspended" && row.runtimeSessionId === payload.runtimeSessionId
        )
        if (!suspended) return
        // Some commands do not need the session back. `/done` winds it down, so
        // waking it only to kill it costs the operator a startup they never see
        // the point of — harnessd answers it here and the session stays down.
        if (payload.sessionControlCommand === "done") {
          const outcome = await supervisedDone(suspended, payload.invocationId, defaultSupervisedDoneDeps())
          if (outcome.status !== "unclaimed") {
            if (outcome.status === "failed") console.error(`harnessd: /done for ${suspended.name}: ${outcome.reason}`)
            return
          }
          console.warn(`harnessd: /done for ${suspended.name} not answered here (${outcome.reason}); resuming instead`)
        }
        console.log(`harnessd: ${payload.invocationId} is waiting for suspended ${suspended.name}; resuming`)
        const release = await acquireProcessLock(resumeActiveLockPath(), { timeoutMs: RECONCILE_LOCK_WAIT_MS })
        let woken
        try {
          woken = wakeAgent(suspended, suspendDeps)
        } finally {
          release()
        }
        ensureTmuxSession(session, true)
        const { unavailable, outcomes } = await resumeActive({
          ...options,
          tmux: session,
          agentIds: new Set([woken.id]),
        })
        if (unavailable) scheduleUnavailableRetry()
        // A wake that fails takes the pane with it (`wakeAgent` killed the
        // window) and leaves the invocation pending, so the scratchpad would
        // otherwise just go quiet. Once per failure streak: a second message
        // into a dead session must not post a second notice.
        const failure = wakeFailureDetail(outcomes.get(woken.id))
        if (!failure) {
          notifiedWakeFailures.delete(woken.id)
          return
        }
        console.error(`harnessd: wake of ${woken.name} failed: ${failure}`)
        if (notifiedWakeFailures.has(woken.id)) return
        // Recorded on delivery, not on attempt: a notice the network ate would
        // otherwise suppress every later one and restore the silence.
        const delivered = await postAgentNotice(woken, "a wake-failure notice", formatWakeFailureNotice(failure))
        if (delivered) notifiedWakeFailures.add(woken.id)
      })
      .catch((error) => {
        console.error(`harnessd: wake failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    return reconcileChain
  }

  // Chained like every other pass: winding a session down and reviving one
  // both respawn panes, and the lock alone would only serialize them across
  // processes.
  const sweepIdle = (): Promise<void> => {
    reconcileChain = reconcileChain
      .then(async () => {
        if (options.dryRun || !idleSuspendEnabled()) return
        await suspendIdleSessions({ idleMinutes: IDLE_SUSPEND_AFTER_MS / 60_000, deps: suspendDeps })
      })
      .catch((error) => {
        console.error(`harnessd: idle sweep failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    return reconcileChain
  }

  // Runs whether or not suspension is enabled, and after it on the same chain:
  // rows wound down by an earlier build — or by the pass that just ran — are
  // the ones with nothing left to speak for them.
  const holdPresence = createHeldPresence()
  const holdSuspendedPresence = (): Promise<void> => {
    reconcileChain = reconcileChain
      .then(async () => {
        if (options.dryRun) return
        await holdPresence(readInventory())
      })
      .catch((error) => {
        console.error(`harnessd: held presence failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    return reconcileChain
  }

  await startupReconciliation(defaultStartupReconciliationDeps(() => reconcile(), options.dryRun ?? false))
  const vanishedPanes = createVanishedPaneSweep()

  const transports = targets.map(
    (target) =>
      new BotSupervisorTransport({
        ...target,
        onReady: () => reconcile(),
        onSessionRestored: (payload) => reconcile(payload),
        onInvocationAvailable: (payload) => wake(payload),
        log: (message) => console.warn(`harnessd: supervisor socket: ${message}`),
      })
  )
  console.log(`harnessd: listening for unarchived sessions with ${transports.length} supervisor socket(s)`)
  if (!idleSuspendEnabled()) {
    console.log(
      `harnessd: idle suspension is off (THREA_HARNESSD_IDLE_SUSPEND=${process.env.THREA_HARNESSD_IDLE_SUSPEND})`
    )
  }
  await runWatchLoop({
    runPass: async () => {
      // The daemon runs the checkout directly, so an edit to it reaches every
      // new process and never this one: a wake here validates today's session
      // config with whatever code booted. Exiting hands the restart to systemd;
      // the chain is drained first so no revival is cut in half.
      if (sourceChanged()) {
        console.warn("harnessd: source changed on disk; exiting so systemd restarts it on current code")
        await reconcileChain
        process.exit(0)
      }
      await Promise.all(transports.map((transport) => transport.connect()))
      const pass = vanishedPanes.next()
      let kills: OomKill[] = []
      try {
        kills = oomKills.next()
      } catch (error) {
        // The journal is the brief's source, never the revival's: a failed read
        // costs the nudge, not the session.
        console.warn(`harnessd: OOM journal read failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      // Revival first: it is the pass's one irreversible outcome, and nothing
      // below may stand between the sweep's report and it.
      if (pass.vanished.length > 0) void reviveVanished(pass.vanished.map((entry) => entry.agent))
      await briefs.record(matchOomKills(kills, { ...pass, scopeOfPid, panePidOfScope }))
      await briefs.deliver(pass.live)
      void sweepIdle()
      void holdSuspendedPresence()
    },
    sleep: Bun.sleep,
    intervalMs: reconnectIntervalMs,
    onError: (error) => {
      console.error(`harnessd: supervisor connect failed: ${error instanceof Error ? error.message : String(error)}`)
    },
  })
}

/**
 * Clean up worktrees whose scratchpad was archived while nothing was running to
 * notice. The live-runtime wind-down cannot cover that case; harnessd outlives
 * reboots, so the backstop lives here.
 */
export async function reapArchived(options: { dryRun?: boolean; observingSinceMs?: number } = {}): Promise<void> {
  const target = threaTarget("the reap pass")

  // Same lock as resumeActive: a revive can be recreating the very worktree
  // this pass would force-remove, and they race the server independently.
  const deps = defaultReapDeps(target)
  if (options.observingSinceMs !== undefined) deps.observingSinceMs = options.observingSinceMs
  const release = options.dryRun ? () => {} : await acquireProcessLock(resumeActiveLockPath())
  let outcomes
  try {
    outcomes = await reapArchivedWorktrees(deps, options.dryRun ?? false)
  } finally {
    release()
  }
  if (outcomes.length === 0) {
    console.log("No recorded harness links.")
    return
  }
  const counts = new Map<string, number>()
  for (const outcome of outcomes) {
    console.log(`${outcome.status}\t${outcome.worktree}${outcome.detail ? `\t${outcome.detail}` : ""}`)
    counts.set(outcome.status, (counts.get(outcome.status) ?? 0) + 1)
  }
  console.log(`harnessd: ${[...counts].map(([status, count]) => `${count} ${status}`).join(", ")}`)
}

export async function bootResume(options: ResumeOptions): Promise<void> {
  await watchUnarchived(options)
}

export function installBootResumeAgent(options: ResumeOptions): void {
  installBootResume(options.tmux ?? "threa-agents")
}

export interface ResumeSweepResult {
  /** Threa was unreachable, so the sweep stopped early and owes a backoff retry. */
  unavailable: boolean
  /** Per-agent decision, keyed by agent id, for a caller that revived one row and needs to know how it went. */
  outcomes: Map<string, ReviveOutcome>
}

export async function resumeActive(
  options: ResumeOptions,
  target?: BotSessionRestoredPayload
): Promise<ResumeSweepResult> {
  if (options.dryRun) return resumeActiveUnlocked(options, target)
  const release = await acquireProcessLock(resumeActiveLockPath())
  try {
    return await resumeActiveUnlocked(options, target)
  } finally {
    release()
  }
}

export type ReviveStatus =
  | "started"
  | "would start"
  | "already running"
  | "blocked"
  | "failed"
  | "skipped stopped"
  | "skipped suspended"
  | "skipped missing link"
  | "skipped missing credentials"
  | "skipped missing session id"
  | "skipped missing cwd"
  | "skipped occupied"
  | "skipped identity mismatch"
  | "skipped archived"
  | "skipped inaccessible"
  | "skipped unavailable"

export interface ReviveOutcome {
  status: ReviveStatus
  detail?: string
}

export interface ReviveDeps {
  claudeConfig: ThreaChannelConfig
  piConfig: PiRemoteConfig
  paneStatus: (agent: ManagedAgent) => ManagedAgentPane["status"]
  /**
   * Probe a live Claude pane for a blocking interstitial (resume prompt,
   * unrecognized menu) and auto-answer the known-safe ones. Returns an outcome
   * when the pane needed attention, undefined when it is genuinely healthy —
   * a pane sitting at "resume from summary?" is alive but cannot run a turn,
   * which read as "already running" until 2026-08-10.
   */
  unblockAlivePane: (agent: ManagedAgent, dryRun: boolean) => Promise<ReviveOutcome | undefined>
  /** Live Claude pids already in this worktree, corroborated against the process table. */
  claudeProcessesIn: (worktree: string) => number[]
  pathExists: (path: string) => boolean
  scratchpadStatus: (params: {
    baseUrl: string
    workspaceId: string
    apiKey: string
    streamId: string
  }) => Promise<ScratchpadStatus>
  preflight: (params: Parameters<typeof preflightRuntimeSession>[0]) => Promise<RuntimePreflightResult>
  restoreWorktree: (agent: ManagedAgent) => { restored: boolean; reason?: string }
  restorableWorktree: (agent: ManagedAgent) => { repo: string } | { reason: string }
  piLink: (runtimeSessionId: string) => PiRemoteSession | undefined
  /** The one identity resolver, injected so a revival decision is testable without the local stores. */
  claudeIdentity: (agent: ManagedAgent, config: ThreaChannelConfig) => ResolvedRuntimeIdentity
  resumeRuntime: (agent: ManagedAgent, options: ResumeOptions) => Promise<SpawnResult>
  persist: (agent: ManagedAgent) => void
  killWindow: (windowId: string) => void
}

export function defaultReviveDeps(): ReviveDeps {
  return {
    claudeConfig: readThreaChannelConfig(),
    piConfig: readPiRemoteConfig(),
    paneStatus: (agent) => resolveManagedAgentPane(agent).status,
    unblockAlivePane: async (agent, dryRun) => {
      // Only a "found" pane: typing into an unverified match risks a stranger's
      // window (same refusal the steer/kill paths make).
      const resolved = resolveManagedAgentPane(agent)
      if (resolved.status !== "found") return undefined
      const text = capturePane(resolved.pane.paneId)
      const state = classifyClaudePane(text)
      if (state === "idle" || state === "working") return undefined
      if (dryRun) return { status: "blocked", detail: `${state}: ${blockedPromptSummary(text)}` }
      // The walker owns menu handling too — its 3-sighting streak filters
      // mid-render flashes a single classification would misreport as blocked.
      const boot = await acceptClaudeBootPrompts(resolved.pane.paneId, undefined, { waitMs: 15_000 })
      if (boot.state === "idle") return { status: "already running", detail: `cleared blocking ${state}` }
      // blocked or timeout: either way the pane did not reach an idle
      // composer, and claiming "answered" here is the false-online report this
      // path exists to kill.
      return { status: "blocked", detail: blockedPromptSummary(boot.lastCapture) }
    },
    claudeProcessesIn: liveClaudePidsIn,
    pathExists: existsSync,
    scratchpadStatus: fetchScratchpadStatus,
    preflight: preflightRuntimeSession,
    // The profile the worktree was provisioned under, not the built-in default:
    // a row whose profile declares its own setup would otherwise silently run
    // `bun run setup:worktree` on revival instead.
    restoreWorktree: (agent) =>
      restoreManagedWorktree(
        agent,
        agent.worktree
          ? profileForWorktree(agent.worktree, agent.runtime === "pi" ? "pi-local" : "claude-code-channel")
          : DEFAULT_PROFILE
      ),
    restorableWorktree: restorableWorktreeSource,
    piLink: readPiRemoteSession,
    claudeIdentity: claudeAgentIdentity,
    resumeRuntime: (agent, options) => spawnerFor(agent.runtime).resume(agent, options),
    persist: upsertAgent,
    killWindow: (windowId) => {
      output(["tmux", "kill-window", "-t", windowId], { allowFailure: true })
    },
  }
}

/** One agent's eligibility decision and (outside dry-run) revival. Undefined = not the targeted restore event's agent. */
export async function reviveAgent(
  storedAgent: ManagedAgent,
  options: ResumeOptions,
  deps: ReviveDeps,
  target?: BotSessionRestoredPayload
): Promise<ReviveOutcome | undefined> {
  let agent = storedAgent
  // A `clear` whose relaunch failed left the kill done and the fresh start owed:
  // reviving without it silently restores the conversation the operator dropped.
  const fresh = Boolean(options.fresh || agent.clearPendingAt)
  if (agent.runtime === "pi" && !agent.scratchpadUrl && agent.runtimeSessionId) {
    const link = deps.piLink(agent.runtimeSessionId)
    if (link) {
      agent = { ...agent, scratchpadUrl: link.scratchpadUrl, instanceId: link.instanceId, updatedAt: now() }
      if (!options.dryRun) deps.persist(agent)
      console.log(`repair-inventory\t${agent.name}\tPi remote link recovered`)
    }
  }
  const scratchpad = agent.scratchpadUrl ? parseScratchpadUrl(agent.scratchpadUrl) : undefined
  const paneStatus = deps.paneStatus(agent)
  // A targeted restore event decides one agent, so logging the whole inventory
  // would bury the line this exists to surface.
  if (!target || scratchpad?.streamId === target.rootStreamId) {
    const recorded = agent.runtimeSessionId ?? "-"
    const claude = agent.runtime === "claude" && Boolean(agent.worktree)
    const identity = claude ? deps.claudeIdentity(agent, deps.claudeConfig) : undefined
    // `drifted` is measured against the DERIVATION, not the resolution. Scoring
    // it against the resolved id makes it structurally unreachable — the
    // inventory rung returns the recorded id, so the two always agree — and
    // this is the line that surfaced the 2026-07-28 duplicate-session storm.
    const derived = claude ? deriveClaudeRuntimeIdentity(agent.worktree!, deps.claudeConfig).runtimeSessionId : "-"
    console.log(
      `resolve\t${agent.name}\t${identityVerdict(paneStatus, recorded, derived)}\t${recorded}\t${derived}\t${identity?.runtimeSessionId ?? "-"}\t${identity?.source ?? "-"}`
    )
  }
  // Ambiguity counts as alive: the next move is spawning a replacement, and a
  // duplicate agent is worse than a missed revival.
  if (paneStatus !== "missing") {
    if (agent.runtime === "claude") {
      const outcome = await deps.unblockAlivePane(agent, Boolean(options.dryRun))
      if (outcome) return outcome
    }
    return { status: "already running" }
  }
  if (agent.status === "stopped") return { status: "skipped stopped" }
  // Its pane holds a placeholder, so every sweep sees a missing runtime and
  // would restart the session harnessd deliberately wound down. Only the wake
  // path clears the mark, and it does so before handing the row back here.
  if (agent.status === "suspended") return { status: "skipped suspended" }
  if (!agent.scratchpadUrl) return { status: "skipped missing link", detail: "no scratchpad URL recorded" }
  if (!scratchpad) return { status: "skipped missing link", detail: `invalid scratchpad URL: ${agent.scratchpadUrl}` }
  if (target && scratchpad.streamId !== target.rootStreamId) return undefined
  if (target) {
    let targetInstanceId = agent.instanceId
    let targetRuntimeSessionId = agent.runtimeSessionId
    if (agent.runtime === "pi" && targetRuntimeSessionId) {
      targetInstanceId ??= deps.piLink(targetRuntimeSessionId)?.instanceId
    } else if (agent.runtime === "claude" && !targetInstanceId && !targetRuntimeSessionId && agent.worktree) {
      const identity = deps.claudeIdentity(agent, deps.claudeConfig)
      targetInstanceId = identity.instanceId
      targetRuntimeSessionId = identity.runtimeSessionId
    }
    if (
      !restoredSessionMatches(
        { rootStreamId: scratchpad.streamId, instanceId: targetInstanceId, runtimeSessionId: targetRuntimeSessionId },
        target
      )
    ) {
      return { status: "skipped identity mismatch", detail: "restore event identity does not match inventory" }
    }
  }
  const runtimeConfig = agent.runtime === "pi" ? deps.piConfig : deps.claudeConfig
  const credentials =
    agent.activeStreamId && agent.activeStreamId !== scratchpad.streamId
      ? requireThreadSessionTarget(runtimeConfig, "revive the attached runtime")
      : runtimeLifecycleTarget(runtimeConfig)
  const { baseUrl, workspaceId, apiKey } = credentials ?? { baseUrl: configuredThreaBaseUrl(runtimeConfig) }
  if (scratchpad.baseUrl !== baseUrl) {
    return {
      status: "skipped identity mismatch",
      detail: "scratchpad URL origin does not match configured Threa base URL",
    }
  }
  if (workspaceId && scratchpad.workspaceId && workspaceId !== scratchpad.workspaceId) {
    return { status: "skipped identity mismatch", detail: "scratchpad workspace does not match configured workspace" }
  }
  const targetWorkspaceId = scratchpad.workspaceId || workspaceId
  if (!targetWorkspaceId || !apiKey) return { status: "skipped missing credentials" }

  // A targeted restore event is the server saying this stream is live again, so it
  // always probes; only the untargeted sweep honours the backoff.
  if (options.respectProbeBackoff && !target && probeSuppressed(agent, Date.now())) {
    return {
      status: `skipped ${agent.probeVerdict ?? "inaccessible"}`,
      detail: `probe suppressed until ${agent.probeBackoffUntil}`,
    }
  }
  const status = await deps.scratchpadStatus({
    baseUrl,
    workspaceId: targetWorkspaceId,
    apiKey,
    streamId: scratchpad.streamId,
  })
  // Archived backs off exactly as 403/404 does. Both are settled answers that
  // outlive a pass, and re-probing an archived scratchpad every 60s is the same
  // noise a 403 one made — this row has no way back except an unarchive, which
  // arrives as a restore event and skips the backoff above. The verdict is
  // stored because the tombstone pass runs after this one and would otherwise
  // have to re-ask.
  if (status === "inaccessible" || status === "archived") {
    const backedOff = withProbeBackoff(agent, { verdict: status, intervalMs: watchIntervalMs(), nowMs: Date.now() })
    if (!options.dryRun) deps.persist(backedOff)
    return { status: `skipped ${status}`, detail: `next probe after ${backedOff.probeBackoffUntil}` }
  }
  if (status !== "unavailable") {
    const cleared = withoutProbeBackoff(agent, Date.now())
    if (cleared) {
      if (!options.dryRun) deps.persist(cleared)
      agent = cleared
    }
  }
  if (status !== "active") return { status: `skipped ${status}` }
  if (agent.runtime === "pi" && !agent.runtimeSessionId) {
    return { status: "skipped missing session id", detail: "original Pi --session-id is not recorded" }
  }
  if (agent.runtime === "claude" && Boolean(agent.instanceId) !== Boolean(agent.runtimeSessionId)) {
    return { status: "skipped missing session id", detail: "incomplete Claude runtime identity" }
  }
  const piLink = agent.runtimeSessionId ? deps.piLink(agent.runtimeSessionId) : undefined
  if (agent.runtime === "pi" && !piLink) {
    return { status: "skipped missing session id", detail: "Pi remote link is missing or disabled" }
  }
  if (agent.runtime === "pi" && piLink?.rootStreamId !== scratchpad.streamId) {
    return {
      status: "skipped identity mismatch",
      detail: `Pi remote link root mismatch: expected ${scratchpad.streamId}, got ${piLink?.rootStreamId}`,
    }
  }
  if (agent.runtime === "pi" && agent.instanceId && agent.instanceId !== piLink?.instanceId) {
    return {
      status: "skipped identity mismatch",
      detail: `Pi remote instance mismatch: expected ${agent.instanceId}, got ${piLink?.instanceId}`,
    }
  }

  const worktreeMissing = !agent.worktree || !deps.pathExists(agent.worktree)
  if (worktreeMissing && !options.recreateWorktree) {
    return { status: "skipped missing cwd", detail: agent.worktree ?? "no worktree path recorded" }
  }
  if (worktreeMissing) {
    const source = deps.restorableWorktree(agent)
    if ("reason" in source) return { status: "skipped missing cwd", detail: source.reason }
  }
  // Second, tmux-independent liveness source, checked only here because it
  // costs a `ps` per registry entry and only a would-be launch needs it.
  // On 2026-07-28 the pane check alone let nine passes each start another
  // Claude in one worktree, all claiming the same runtime session; the process
  // table would have said "occupied" on the second pass regardless of whatever
  // the pane lookup was doing.
  if (agent.runtime === "claude" && agent.worktree) {
    const occupants = deps.claudeProcessesIn(agent.worktree)
    if (occupants.length > 0) {
      return {
        status: "skipped occupied",
        detail: `Claude already running in ${agent.worktree} (pid ${occupants.join(", ")})`,
      }
    }
  }
  // Dry-run exits before preflight: registering the bot-runtime session mutates server state.
  if (options.dryRun) {
    return {
      status: "would start",
      detail: `${agent.scratchpadUrl}${worktreeMissing ? " (recreates worktree)" : ""}`,
    }
  }
  if (worktreeMissing) {
    const worktree = deps.restoreWorktree(agent)
    if (worktree.reason) return { status: "skipped missing cwd", detail: worktree.reason }
    if (worktree.restored) console.log(`restore-worktree\t${agent.name}\t${agent.worktree}`)
  }
  if (!agent.worktree || !deps.pathExists(agent.worktree)) {
    return { status: "skipped missing cwd", detail: agent.worktree ?? "no worktree path recorded" }
  }

  let instanceId: string
  let runtimeSessionId: string
  if (agent.runtime === "pi") {
    instanceId = piLink!.instanceId
    runtimeSessionId = agent.runtimeSessionId!
  } else {
    const identity = deps.claudeIdentity(agent, deps.claudeConfig)
    instanceId = identity.instanceId
    runtimeSessionId = identity.runtimeSessionId
  }

  const configuredDisplayName =
    agent.runtime === "pi" ? deps.piConfig.defaultDisplayName : deps.claudeConfig.displayName
  const displayPrefix =
    process.env.THREA_DISPLAY_NAME || configuredDisplayName || (agent.runtime === "pi" ? "Pi" : "Claude Code")
  const displayName = `${displayPrefix} - ${basename(agent.worktree)}`.slice(0, 100)
  const preflight = await deps.preflight({
    baseUrl,
    workspaceId: targetWorkspaceId,
    apiKey,
    runtimeKind: agent.runtime === "pi" ? "pi-local" : "claude-code-channel",
    instanceId,
    runtimeSessionId,
    displayName,
    localCwd: agent.worktree,
    expectedRootStreamId: scratchpad.streamId,
    labelName: process.env.THREA_DEFAULT_LABEL || runtimeConfig.defaultLabel || "coding",
  })
  if (preflight.status === "mismatch") {
    return {
      status: "skipped identity mismatch",
      detail: `session link root mismatch: expected ${preflight.expectedRootStreamId}, got ${preflight.rootStreamId}`,
    }
  }
  if (preflight.status !== "linked") return { status: `skipped ${preflight.status}`, detail: preflight.reason }

  const resumableAgent = { ...agent, instanceId, runtimeSessionId }
  let result: SpawnResult
  try {
    result = await deps.resumeRuntime(resumableAgent, { ...options, fresh })
  } catch (error) {
    deps.persist({ ...resumableAgent, status: "error", updatedAt: now(), lastOutput: String(error).slice(-4000) })
    return { status: "failed", detail: `launch failed: ${error instanceof Error ? error.message : String(error)}` }
  }
  // Archive-during-launch TOCTOU: the preflight passed, but if the scratchpad
  // was archived/deleted before the runtime attached, the window would wedge
  // and read as "already running" forever — verify and kill instead of record.
  // "unavailable" keeps the window: can't verify, and the runtime reconnects.
  const recheck = await deps.scratchpadStatus({
    baseUrl,
    workspaceId: targetWorkspaceId,
    apiKey,
    streamId: scratchpad.streamId,
  })
  if (recheck === "archived" || recheck === "inaccessible") {
    if (result.tmuxWindowId) deps.killWindow(result.tmuxWindowId)
    deps.persist({
      ...resumableAgent,
      status: "error",
      updatedAt: now(),
      lastOutput: `scratchpad became ${recheck} during launch; window killed`,
    })
    return { status: `skipped ${recheck}`, detail: "scratchpad state changed during launch; window killed" }
  }
  try {
    deps.persist({
      ...resumableAgent,
      tmuxSession: result.tmuxSession,
      tmuxWindow: result.tmuxWindow,
      tmuxWindowId: result.tmuxWindowId,
      tmuxPaneId: result.tmuxPaneId,
      status: "online",
      updatedAt: now(),
      lastOutput: result.output.slice(-4000),
      // The only path that clears it: every other persist here leaves the row
      // still owing a fresh start.
      clearPendingAt: undefined,
    })
  } catch (error) {
    // Inventory lost the new window identity, so a later pass would search the
    // old fields and double-start — kill the untracked window instead.
    if (result.tmuxWindowId) deps.killWindow(result.tmuxWindowId)
    return {
      status: "failed",
      detail: `inventory write failed after launch; window killed: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  const detail =
    agent.runtime === "claude" ? `bypass ${recordedNoYolo(agent) ? "disabled" : "enabled"}` : "Pi session reused"
  return { status: "started", detail }
}

async function resumeActiveUnlocked(
  options: ResumeOptions,
  target?: BotSessionRestoredPayload
): Promise<ResumeSweepResult> {
  const deps = defaultReviveDeps()
  const rows = readInventory()
  // A targeted restore is the server saying this scratchpad came back, which is
  // exactly the evidence a tombstone lacks.
  const agents = latestAgentsByIdentity(rows, undefined, Boolean(target)).filter(
    (agent) => !options.agentIds || options.agentIds.has(agent.id)
  )
  const excluded = target || options.agentIds ? 0 : rows.filter((agent) => agent.tombstonedAt).length
  if (excluded > 0) console.log(`harnessd: ${excluded} tombstoned row(s) not evaluated`)
  const outcomes = new Map<string, ReviveOutcome>()
  if (agents.length === 0) {
    console.log("No managed agents.")
    return { unavailable: false, outcomes }
  }
  const counts = new Map<ReviveStatus, number>()
  let unavailable = false
  let evaluated = 0
  for (const agent of agents) {
    evaluated += 1
    const outcome = await reviveAgent(agent, options, deps, target)
    if (!outcome) continue
    outcomes.set(agent.id, outcome)
    console.log(`${outcome.status}\t${agent.name}${outcome.detail ? `\t${outcome.detail}` : ""}`)
    counts.set(outcome.status, (counts.get(outcome.status) ?? 0) + 1)
    if (outcome.status === "skipped unavailable") {
      unavailable = true
      break
    }
  }
  const parts = [...counts.entries()].map(([status, count]) => `${count} ${status}`)
  if (unavailable && evaluated < agents.length) {
    parts.push(`${agents.length - evaluated} not evaluated (sweep aborted while Threa unavailable)`)
  }
  if (parts.length > 0) console.log(`harnessd: ${parts.join(", ")}`)
  return { unavailable, outcomes }
}

/**
 * Wind idle Claude sessions down. Named row or whole inventory, one lock, one
 * report — the automatic sweep in `watch-unarchived` calls the same function
 * so a manual run and an unattended pass cannot drift apart.
 *
 * Shares `resume-active.lock` with the revive, reap and tombstone passes: a
 * revival racing this would respawn the very pane it is placing a placeholder
 * in.
 */
export async function suspendIdleSessions(request: {
  ref?: string
  dryRun?: boolean
  idleMinutes: number
  deps?: SuspendDeps
}): Promise<SuspendOutcome[]> {
  const deps = request.deps ?? defaultSuspendDeps()
  const candidates = request.ref
    ? [findAgent(request.ref)]
    : readInventory().filter((agent) => agent.status === "online" && agent.runtime === "claude" && !agent.tombstonedAt)
  const release = request.dryRun ? () => {} : await acquireProcessLock(resumeActiveLockPath())
  const outcomes: SuspendOutcome[] = []
  try {
    for (const agent of candidates) {
      const outcome = suspendAgent(agent, deps, {
        thresholdMs: request.idleMinutes * 60_000,
        dryRun: request.dryRun,
      })
      outcomes.push(outcome)
      // A named row reports every verdict; a sweep over the whole inventory
      // would otherwise print a refusal line for each of a dozen busy agents
      // every pass.
      if (request.ref || outcome.status !== "skipped") {
        console.log(`${outcome.status}\t${agent.name}\t${outcome.detail}`)
      }
    }
  } finally {
    release()
  }
  return outcomes
}

export function holdAgent(ref: string, minutes: number): void {
  const agent = findAgent(ref)
  const until = new Date(Date.now() + minutes * 60_000).toISOString()
  upsertAgent({ ...agent, suspendHoldUntil: until, updatedAt: now() })
  console.log(`harnessd: ${agent.name} is held against the idle sweep until ${until}`)
}

export function unholdAgent(ref: string): void {
  const agent = findAgent(ref)
  upsertAgent({ ...agent, suspendHoldUntil: undefined, updatedAt: now() })
  console.log(`harnessd: ${agent.name} is back under the idle sweep`)
}

export function listAgents(): void {
  const agents = readInventory()
  if (agents.length === 0) {
    console.log("No managed agents.")
    return
  }
  for (const agent of agents) {
    const tmux = agent.tmuxSession && agent.tmuxWindow ? `${agent.tmuxSession}:${agent.tmuxWindow}` : "-"
    const thread = agent.activeStreamId ? `\t${agent.activeStreamId}` : ""
    const marker = agent.tombstonedAt ? "\ttombstoned" : ""
    console.log(
      `${agent.id}\t${agent.status}\t${agent.runtime}\t${agent.name}\t${tmux}\t${agent.scratchpadUrl ?? "-"}${thread}${marker}`
    )
  }
}

export function stopAgent(ref: string): void {
  const agent = findAgent(ref)
  const target = resolveAgentTarget(agent).windowId
  const result = output(["tmux", "kill-window", "-t", target], { allowFailure: true })
  if (result.exitCode !== 0) die(result.stderr.trim() || `tmux kill-window failed for ${target}`)
  upsertAgent({ ...agent, status: "stopped", updatedAt: now() })
  console.log(`harnessd: stopped ${agent.name} (${target})`)
}

const CLEAR_DRAIN_POLL_MS = 250
const CLEAR_DRAIN_TIMEOUT_MS = 15_000

export interface ClearDeps {
  findAgent: (ref: string) => ManagedAgent
  resolvePane: (agent: ManagedAgent) => ReturnType<typeof resolveManagedAgentPane>
  killWindow: (windowId: string) => void
  claudePidsIn: (worktree: string) => number[]
  sleep: (ms: number) => Promise<void>
  /** Same lock as resumeActive: held across kill→drain→relaunch so the watcher cannot resume the old conversation in between. */
  lock: () => Promise<() => void>
  persist: (agent: ManagedAgent) => void
  revive: (agent: ManagedAgent, options: ResumeOptions) => Promise<ReviveOutcome | undefined>
}

export function defaultClearDeps(): ClearDeps {
  return {
    findAgent,
    resolvePane: (agent) => resolveManagedAgentPane(agent),
    killWindow: (windowId) => {
      const result = output(["tmux", "kill-window", "-t", windowId], { allowFailure: true })
      if (result.exitCode !== 0) die(result.stderr.trim() || `tmux kill-window failed for ${windowId}`)
    },
    claudePidsIn: liveClaudePidsIn,
    sleep: Bun.sleep,
    lock: () => acquireProcessLock(resumeActiveLockPath()),
    persist: upsertAgent,
    revive: (agent, options) => reviveAgent(agent, options, defaultReviveDeps()),
  }
}

/**
 * Both liveness sources have to agree the old conversation is gone: the pane
 * can vanish while the runtime is still writing its transcript, and relaunching
 * into that overlap is how one worktree ends up with two Claudes.
 */
async function drainClearedRuntime(agent: ManagedAgent, deps: ClearDeps): Promise<void> {
  const attempts = Math.ceil(CLEAR_DRAIN_TIMEOUT_MS / CLEAR_DRAIN_POLL_MS)
  for (let attempt = 0; attempt <= attempts; attempt += 1) {
    if (attempt > 0) await deps.sleep(CLEAR_DRAIN_POLL_MS)
    const paneGone = deps.resolvePane(agent).status === "missing"
    const processGone = agent.runtime !== "claude" || !agent.worktree || deps.claudePidsIn(agent.worktree).length === 0
    if (paneGone && processGone) return
  }
  die(
    `${agent.name}: the runtime did not exit within ${CLEAR_DRAIN_TIMEOUT_MS / 1000}s of the kill; nothing was relaunched`
  )
}

/** Kill the agent's window and relaunch it on the same scratchpad with no conversation history. Never automatic. */
export async function clearAgent(ref: string, deps: ClearDeps = defaultClearDeps()): Promise<void> {
  const found = deps.findAgent(ref)
  const release = await deps.lock()
  try {
    const resolved = deps.resolvePane(found)
    // Same refusal `resolveAgentTarget` makes, minus its "missing" case: clearing
    // an agent that is already down is a fresh revive, not an error.
    if (resolved.status === "ambiguous") die(`${found.name}: ${resolved.reason}`)
    if (resolved.status === "unverified") die(`${found.name}: ${resolved.reason}; restart the managed session`)
    // Recorded BEFORE the kill, and only past the refusals: once the pane dies the
    // relaunch can still fail, and a watcher sweep would then revive the very
    // conversation the operator asked to leave behind. The marker survives that
    // gap so the next revival completes the clear instead of undoing it.
    // Clear on a stopped agent is an explicit restart request; reviveAgent refuses "stopped".
    const stamp = now()
    const agent: ManagedAgent = {
      ...found,
      status: found.status === "stopped" ? "starting" : found.status,
      clearPendingAt: stamp,
      updatedAt: stamp,
    }
    deps.persist(agent)
    if (resolved.status === "found") {
      deps.killWindow(resolved.pane.windowId)
      await drainClearedRuntime(agent, deps)
    }
    const outcome = (await deps.revive(agent, { fresh: true })) ?? die("revive returned no outcome")
    console.log(`${outcome.status}\t${agent.name}${outcome.detail ? `\t${outcome.detail}` : ""}`)
    if (outcome.status !== "started") {
      die(
        `clear did not start ${agent.name}: ${outcome.status}; the fresh start is still pending and the next revival ('threa-harnessd up' or the watcher) completes it`
      )
    }
  } finally {
    release()
  }
}

/**
 * The pane to act on, resolved by runtime identity rather than the recorded
 * tmux id — which a new tmux server hands to somebody else. Read-only: the
 * stored ids are a tie-breaker, never the answer, so there is nothing to
 * repair.
 */
function resolveAgentTarget(
  agent: ManagedAgent,
  panes?: LocalTmuxPane[],
  links: () => HarnessLink[] = readHarnessLinks
): LocalTmuxPane {
  const resolved = resolveManagedAgentPane(agent, panes, undefined, undefined, links)
  if (resolved.status === "ambiguous") die(`${agent.name}: ${resolved.reason}`)
  if (resolved.status === "missing") die(`${agent.name} has no live tmux pane`)
  // Killing or typing into the wrong window is the failure this resolver
  // exists to prevent, so an id we cannot corroborate is not good enough.
  if (resolved.status === "unverified") die(`${agent.name}: ${resolved.reason}; restart the managed session`)
  return resolved.pane
}

/** Nudge the linked agent's TUI with Enter (e.g. accept a blocking prompt). */
export function kickAgent(
  ref: string,
  send: typeof sendKeys = sendKeys,
  discover: (runtimeSessionId: string) => LocalTmuxPane | undefined = findLocalClaudeChannelPane,
  panes?: LocalTmuxPane[],
  links: () => HarnessLink[] = readHarnessLinks
): void {
  const managed = findAgentOrUndefined(ref, readInventoryReadonly())
  if (managed) {
    const target = resolveAgentTarget(managed, panes, links).paneId
    send(target, ["Enter"])
    console.log(`harnessd: kicked ${target}`)
    return
  }

  const pane = discover(ref)
  if (!pane) {
    die(`no managed agent found for ${ref}; no live local Claude channel pane matched that runtime session`)
  }
  send(pane.paneId, ["Enter"])
  console.log(
    `harnessd: kicked unmanaged Claude channel pane ${pane.paneId} (PID ${pane.panePid}, ${pane.sessionName}:${pane.windowName})`
  )
}

/** Send Esc to interrupt the agent's current turn (Claude Code / Pi) without killing the window. */
export function interruptAgent(ref: string): void {
  const target = resolveAgentTarget(findAgent(ref)).paneId
  sendKeys(target, ["Escape"])
  console.log(`harnessd: interrupted ${target}`)
}

/** Interrupt the current turn, then (if given) type a follow-up and submit it. */
export function steerAgent(ref: string, text: string): void {
  const target = resolveAgentTarget(findAgent(ref)).paneId
  sendKeys(target, ["Escape"])
  if (text) {
    // Esc restores the interrupted message into the input box; clear it (Ctrl-U)
    // before typing so the follow-up doesn't concatenate with that residue and
    // submit as a plain prompt.
    sendKeys(target, ["C-u"])
    sendKeys(target, ["-l", text])
    sendKeys(target, ["Enter"])
  }
  console.log(`harnessd: steered ${target}`)
}

/** Raw `tmux send-keys` passthrough to the agent's pane (tokens follow tmux rules). */
export function sendKeysToAgent(ref: string, keys: string[]): void {
  if (keys.length === 0) die("keys requires at least one key or token")
  const target = resolveAgentTarget(findAgent(ref)).paneId
  sendKeys(target, keys)
  console.log(`harnessd: sent keys to ${target}`)
}

export function attachAgent(ref: string): void {
  const agent = findAgent(ref)
  const pane = resolveAgentTarget(agent)
  const target = pane.windowId
  if (process.env.TMUX) {
    const result = Bun.spawnSync(["tmux", "switch-client", "-t", target], { stdout: "inherit", stderr: "pipe" })
    if (result.exitCode !== 0) die(result.stderr.toString().trim() || `tmux switch-client failed for ${target}`)
    return
  }

  const select = output(["tmux", "select-window", "-t", target], { allowFailure: true })
  if (select.exitCode !== 0) die(select.stderr.trim() || `tmux select-window failed for ${target}`)
  const attach = Bun.spawnSync(["tmux", "attach-session", "-t", pane.sessionName], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "pipe",
  })
  if (attach.exitCode !== 0)
    die(attach.stderr.toString().trim() || `tmux attach-session failed for ${pane.sessionName}`)
}

export function doctor(): void {
  const checks: Array<[string, boolean, string]> = [
    ["bun", commandExists("bun"), "required"],
    ["git", commandExists("git"), "required"],
    ["tmux", commandExists("tmux"), "required"],
    ["docker", commandExists("docker"), "needed for setup:worktree"],
    ...SPAWN_RUNTIMES.map((def): [string, boolean, string] => [
      def.binary,
      Boolean(resolveRuntimeBinary(def)),
      `needed for ${def.label} agents`,
    ]),
    [
      "tmux attached session",
      Boolean(attachedTmuxSession()),
      attachedTmuxSession()
        ? `windows spawn into '${attachedTmuxSession()}'`
        : "no attached session; falls back to session '0'",
    ],
    [
      "tmux session 0 (fallback)",
      output(["tmux", "has-session", "-t", "0"], { allowFailure: true }).exitCode === 0,
      "used when nothing is attached",
    ],
  ]
  for (const [name, ok, note] of checks) {
    console.log(`${ok ? "ok" : "missing"}\t${name}\t${note}`)
  }
  // A pane scan that never ran must not report zero drift: "0 of nothing" is
  // indistinguishable from a clean fleet, which is the shape of miss this
  // command exists to catch (INV-11).
  let panes: LocalTmuxPane[] | undefined
  let paneError: string | undefined
  try {
    panes = listLocalTmuxPanes()
  } catch (error) {
    paneError = error instanceof Error ? error.message : String(error)
  }
  const drift = identityConsistency({ panes: panes ?? [], config: readThreaChannelConfig() })
  const driftChecks: Array<[string, number | undefined]> = [
    ["identity drift (inventory rows)", drift.inventoryRows],
    ["identity drift (link records)", drift.linkRecords],
    ["identity drift (live panes)", panes ? drift.livePanes : undefined],
  ]
  console.log(
    `${drift.identityless === 0 ? "ok" : "drift"}\tidentity (rows with no recorded identity)\t${drift.identityless} resolve only by deriving from the hostname`
  )
  for (const [name, count] of driftChecks) {
    if (count === undefined) {
      console.log(`unknown\t${name}\tcould not inspect local tmux panes: ${paneError}`)
      continue
    }
    console.log(
      `${count === 0 ? "ok" : "drift"}\t${name}\t${count} carry an identity today's derivation cannot reproduce`
    )
  }
  // Live-pane interstitial scan: a Claude pane parked at an interactive prompt
  // (resume-from-summary, unknown menu) is alive to every process check but
  // cannot run a turn — the 2026-08-10 "online but dead" incident. `up`
  // auto-answers the safe ones; doctor only reports.
  for (const agent of panes ? readInventory() : []) {
    if (agent.runtime !== "claude" || agent.status === "stopped" || agent.tombstonedAt) continue
    // A suspended pane holds harnessd's own placeholder, which is neither idle
    // nor working; reporting it blocked would be reporting a wind-down as a fault.
    if (agent.status === "suspended") continue
    let verdict: string
    try {
      const resolved = resolveManagedAgentPane(agent, panes)
      if (resolved.status !== "found") continue
      const capture = capturePane(resolved.pane.paneId)
      const state = classifyClaudePane(capture)
      if (state === "idle" || state === "working") continue
      verdict = `${state}: ${blockedPromptSummary(capture)} — 'threa-harnessd up' auto-answers safe prompts`
    } catch (error) {
      verdict = `could not inspect pane: ${error instanceof Error ? error.message : String(error)}`
    }
    console.log(`blocked\tpane ${agent.name}\t${verdict}`)
  }
  const profiles = inspectProfiles()
  if (profiles.status === "invalid") {
    console.log(`broken\tprofiles\t${profiles.path}: ${profiles.errors.join("; ")}`)
  } else {
    const names = Object.keys(profiles.profiles)
    console.log(
      `ok\tprofiles\t${profiles.path}${profiles.present ? ` parses; ${names.length} defined${names.length > 0 ? ` (${names.join(", ")})` : ""}` : " (absent; the built-in default applies)"}`
    )
  }
  console.log(`inventory\t${inventoryPath()}`)
  console.log(`repo\t${defaultRepo()}`)
}

export async function inferAndRun(text: string): Promise<void> {
  const lower = text.toLowerCase()
  // eslint-disable-next-line threa/no-natural-language-regex -- `harness do` operator shorthand parses English verbs; routing it through a model is deferred
  if (/\b(list|status|inventory)\b/.test(lower)) {
    listAgents()
    return
  }
  // eslint-disable-next-line threa/no-natural-language-regex -- `harness do` operator shorthand parses English verbs; routing it through a model is deferred
  const stopMatch = lower.match(/\b(stop|kill|archive)\s+([a-z0-9_-]+)/)
  if (stopMatch?.[2]) {
    stopAgent(stopMatch[2])
    return
  }
  // eslint-disable-next-line threa/no-natural-language-regex -- `harness do` operator shorthand parses English verbs; routing it through a model is deferred
  if (/\b(spawn|start|create|new)\b/.test(lower)) {
    const runtime = lower.includes("claude") ? "claude" : "pi"
    const topic = lower
      // eslint-disable-next-line threa/no-natural-language-regex -- `harness do` operator shorthand parses English verbs; routing it through a model is deferred
      .replace(/\b(spawn|start|create|new|agent|worktree|scratchpad|pi|claude|for|a|an|the|please)\b/g, " ")
      .replace(/\s+/g, " ")
      .trim()
    const name = normalizeName(topic || `${runtime}-agent`)
    await spawnAgent({ runtime, name, branch: inferBranch(name, lower), repo: defaultRepo() })
    return
  }
  die(`could not infer command from: ${text}`)
}
