import { readCommandClaim, readHarnessLinks, type CommandClaim, type HarnessLink } from "@threahq/harness-client"
import { threaTarget } from "./commands"
import { now } from "./cli"
import { claimCommandReporter, consoleCommandReporter, type CommandReporter } from "./command-reporter"
import { die } from "./errors"
import { findAgent, upsertAgent } from "./inventory"
import { acquireProcessLock, resumeActiveLockPath } from "./lock"
import {
  decideWindow,
  defaultReapDeps,
  retireIdentities,
  windDownLinkedWorktree,
  type ReapDeps,
  type WindDownDeps,
  type WindowDecisionDeps,
} from "./reap"
import { parseScratchpadUrl } from "./resume"
import { claimThreaTarget, runtimeThreaTarget, type RuntimeTargetResolver } from "./spawners"
import { failureExcerpt, postThrea, type ThreaTarget } from "./threa-http"
import type { ManagedAgent, RuntimeKind } from "./types"

export interface DoneDeps extends WindDownDeps, WindowDecisionDeps, Pick<ReapDeps, "panes" | "pathExists"> {
  findAgent: (ref: string) => ManagedAgent
  lock: () => Promise<() => void>
  persist: (agent: ManagedAgent) => void
  endSession: (identity: {
    runtime: RuntimeKind
    instanceId: string
    runtimeSessionId: string
    exceptInvocationId?: string
  }) => Promise<void>
  readClaim: (path: string) => CommandClaim
  commandReporter: (claim: CommandClaim) => CommandReporter
}

async function endRuntimeSession(
  target: ThreaTarget,
  identity: { instanceId: string; runtimeSessionId: string; exceptInvocationId?: string }
): Promise<void> {
  const response = await postThrea(target, "/bot-runtime/sessions/end", identity)
  if (!response.ok) {
    throw new Error(
      `harnessd: remote cleanup unresolved: could not end runtime session: ${await failureExcerpt(response)}`
    )
  }
}

export function defaultDoneDeps(
  targetForRuntime: RuntimeTargetResolver = runtimeThreaTarget,
  supervisorTarget: ThreaTarget = threaTarget("done")
): DoneDeps {
  const base = defaultReapDeps(supervisorTarget)
  return {
    panes: base.panes,
    pathExists: base.pathExists,
    claudeProcessesIn: base.claudeProcessesIn,
    profileFor: base.profileFor,
    teardown: base.teardown,
    killWindow: base.killWindow,
    awaitExit: base.awaitExit,
    windDown: base.windDown,
    forgetLink: base.forgetLink,
    forgetIdentities: base.forgetIdentities,
    canonicalPath: base.canonicalPath,
    identities: base.identities,
    suspendedAgents: base.suspendedAgents,
    log: base.log,
    findAgent,
    links: readHarnessLinks,
    lock: () => acquireProcessLock(resumeActiveLockPath()),
    persist: upsertAgent,
    endSession: ({ runtime, ...identity }) =>
      endRuntimeSession(targetForRuntime(runtime, "end a runtime session"), identity),
    readClaim: readCommandClaim,
    commandReporter: (claim) =>
      claimCommandReporter(claimThreaTarget(claim, "drive /done", targetForRuntime), claim, "done"),
  }
}

type LinkedAgent = ManagedAgent & { worktree: string; instanceId: string; runtimeSessionId: string }

function linkFor(agent: LinkedAgent, links: HarnessLink[]): HarnessLink {
  const existing = links.find((link) => link.runtimeSessionId === agent.runtimeSessionId)
  if (existing) return existing
  const scratchpad = agent.scratchpadUrl ? parseScratchpadUrl(agent.scratchpadUrl) : undefined
  if (!scratchpad) die(`${agent.name}: no harness link record and no parseable scratchpadUrl to rebuild one`)
  return {
    runtimeKind: agent.runtime === "pi" ? "pi-local" : "claude-code-channel",
    runtimeSessionId: agent.runtimeSessionId,
    instanceId: agent.instanceId,
    rootStreamId: scratchpad.streamId,
    worktree: agent.worktree,
    pid: 0,
    updatedAt: now(),
  }
}

async function windDownForDone(agent: LinkedAgent, link: HarnessLink, deps: DoneDeps): Promise<string> {
  const panes = deps.panes()
  const window = decideWindow(link, panes, deps)
  if (window.kind === "refuse" || window.kind === "drain") die(`${agent.name}: ${window.reason}`)

  if (!deps.pathExists(link.worktree)) {
    if (window.kind === "kill") {
      deps.killWindow(window.pane.windowId)
      await deps.awaitExit(window.pane.panePid)
    }
    deps.forgetLink(link.runtimeSessionId)
    retireIdentities(link.worktree, deps)
    return "Worktree already gone"
  }

  const outcome = await windDownLinkedWorktree(link, window, panes, deps)
  if (outcome.refused !== undefined) die(`${agent.name}: teardown failed, nothing removed: ${outcome.refused}`)
  return outcome.removed ? "Worktree removed" : `Worktree left: ${outcome.reason ?? "unknown reason"}`
}

export interface DoneRequest {
  ref: string
  rootStreamId: string
  claimFile?: string
  claim?: CommandClaim
}

export async function doneAgent(request: DoneRequest, deps: DoneDeps): Promise<void> {
  const claim = request.claimFile ? deps.readClaim(request.claimFile) : request.claim
  const reporter = claim ? deps.commandReporter(claim) : consoleCommandReporter("done")
  try {
    const found = deps.findAgent(request.ref)
    const { worktree, instanceId, runtimeSessionId } = found
    if (!worktree || !instanceId || !runtimeSessionId) die("done needs a linked managed session")
    const agent: LinkedAgent = { ...found, worktree, instanceId, runtimeSessionId }

    const release = await deps.lock()
    try {
      const link = linkFor(agent, deps.links())
      if (link.rootStreamId !== request.rootStreamId) {
        die(`${agent.name}: linked to ${link.rootStreamId}, not ${request.rootStreamId}`)
      }
      await reporter.progress("Committing, pushing and removing the worktree")
      const worktreeOutcome = await windDownForDone(agent, link, deps)
      if (worktreeOutcome !== "Worktree removed") await reporter.progress(worktreeOutcome)

      await reporter.progress("Ending the session link")
      try {
        await deps.endSession({
          runtime: agent.runtime,
          instanceId,
          runtimeSessionId,
          ...(claim ? { exceptInvocationId: claim.invocationId } : {}),
        })
      } finally {
        deps.persist({ ...agent, status: "stopped", updatedAt: now() })
      }
      await reporter.complete()
      console.log(`done\t${agent.name}\t${worktreeOutcome}\tlink ended`)
    } finally {
      release()
    }
  } catch (error) {
    await reporter.fail(error instanceof Error ? error.message : String(error))
    throw error
  } finally {
    reporter.stop()
  }
}
