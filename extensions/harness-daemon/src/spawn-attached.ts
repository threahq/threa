import { readCommandClaim, type CommandClaim } from "@threahq/harness-client"
import { readFileSync, unlinkSync } from "node:fs"
import { spawnAgent } from "./commands"
import { claimCommandReporter, consoleCommandReporter, type CommandReporter } from "./command-reporter"
import { die } from "./errors"
import { claimThreaTarget, runtimeThreaTarget, type RuntimeTargetResolver } from "./spawners"
import { failureExcerpt, postThrea } from "./threa-http"
import type { RuntimeKind, SpawnOptions, SpawnResult } from "./types"

export interface AttachedSpawnDeps {
  spawn: (options: SpawnOptions) => Promise<SpawnResult>
  readBrief: (path: string) => string
  unlinkBrief: (path: string) => void
  brief: (body: {
    runtime: RuntimeKind
    instanceId: string
    runtimeSessionId: string
    content: string
  }) => Promise<void>
  readClaim: (path: string) => CommandClaim
  commandReporter: (claim: CommandClaim) => CommandReporter
  log: (message: string) => void
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

function greetingBrief(options: SpawnOptions, result: SpawnResult): string {
  return [
    `You were just started as \`${options.name}\` and nobody has asked you for anything yet.`,
    `You are working in \`${result.worktree}\` on branch \`${result.branch}\` (tmux window \`${result.tmuxWindow}\`).`,
    "Say hello in a sentence or two, name where you are, and ask what they want done. Do not start any work yet.",
    "Send it with the channel `reply` tool, passing this event's `invocation_id`. Text you write in the terminal never reaches the person who spawned you, and this request stays open until you reply.",
  ].join("\n\n")
}

export async function runAttachedSpawn(options: SpawnOptions, deps: AttachedSpawnDeps): Promise<SpawnResult> {
  if (!options.attach) die("runAttachedSpawn requires options.attach")
  const claim = options.claimFile ? deps.readClaim(options.claimFile) : undefined
  const reporter = claim ? deps.commandReporter(claim) : consoleCommandReporter("spawn")

  let briefPath: string | undefined
  try {
    let content: string | undefined
    let result: SpawnResult
    try {
      if (options.briefFile) {
        briefPath = options.briefFile
        content = deps.readBrief(briefPath)
        if (!content.trim()) die(`--brief-file ${briefPath} is empty`)
      }
      await reporter.progress(`Provisioning a worktree for \`${options.name}\``)
      result = await deps.spawn(options)
    } catch (error) {
      throw new Error(`spawn of \`${options.name}\` failed: ${reason(error)}`, { cause: error })
    }

    const brief = content ?? (result.activeStreamId ? greetingBrief(options, result) : undefined)
    if (brief !== undefined) {
      try {
        await reporter.progress(`Briefing \`${options.name}\``)
        const instanceId = result.instanceId ?? die("spawned agent has no instanceId to brief")
        const runtimeSessionId = result.runtimeSessionId ?? die("spawned agent has no runtimeSessionId to brief")
        await deps.brief({ runtime: options.runtime, instanceId, runtimeSessionId, content: brief })
      } catch (error) {
        throw new Error(
          `\`${options.name}\` started in thread ${result.activeStreamId} but the brief was not delivered: ${reason(error)}`,
          { cause: error }
        )
      }
    }

    await reporter.complete()
    return result
  } catch (error) {
    await reporter.fail(reason(error))
    throw error
  } finally {
    reporter.stop()
    if (briefPath) {
      try {
        deps.unlinkBrief(briefPath)
      } catch (error) {
        deps.log(`harnessd: could not remove brief file ${briefPath}: ${reason(error)}`)
      }
    }
  }
}

export function defaultAttachedSpawnDeps(
  targetForRuntime: RuntimeTargetResolver = runtimeThreaTarget
): AttachedSpawnDeps {
  return {
    spawn: spawnAgent,
    readBrief: (path) => readFileSync(path, "utf8"),
    unlinkBrief: (path) => unlinkSync(path),
    brief: async ({ runtime, ...body }) => {
      const response = await postThrea(
        targetForRuntime(runtime, "deliver a brief"),
        "/bot-runtime/sessions/brief",
        body
      )
      if (!response.ok) throw new Error(`harnessd: could not deliver the brief: ${await failureExcerpt(response)}`)
    },
    readClaim: readCommandClaim,
    commandReporter: (claim) =>
      claimCommandReporter(claimThreaTarget(claim, "drive /spawn", targetForRuntime), claim, "spawn"),
    log: (message) => console.error(message),
  }
}
