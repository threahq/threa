import { resolve } from "node:path"
import type { AdoptOptions } from "./adopt"
import type { DoneRequest } from "./done"
import { die } from "./errors"
import type { ReconnectOptions } from "./reconnect"
import { isRuntimeKind, runtimeDefinition, SPAWN_RUNTIMES } from "./runtimes"
import type { ResumeOptions, SpawnOptions } from "./types"

export function usage(): never {
  console.log(`threa-harnessd

Usage:
  threa-harnessd spawn <pi|claude> --name <name> [--branch <ref>] [--repo <path>] [--tmux <session>] [--skip-setup]
      [--cwd <path>] [--profile <name>]   (--cwd uses an existing folder and provisions nothing)
      [--model <model>] [--thinking <level>]   (what the runtime starts on; revivals reuse both)
      [--attach <root-stream-id> --anchor <anchor-id> [--brief-file <path>] [--claim-file <path>]]   (link to a thread under that scratchpad instead of creating one)
      [--instance-id <id> --runtime-session-id <id> --root-stream-id <stream-id>]   (with --cwd: start the session Threa already linked to that scratchpad, never creating one)
  threa-harnessd do <natural language command>
  threa-harnessd list
  threa-harnessd up [--tmux <session>] [--dry-run] [--recreate-worktree]
  threa-harnessd resume-active                (alias of up; also revive-unarchived, restore-active)
  threa-harnessd reap [--dry-run]             (clean up worktrees whose scratchpad was archived while nothing was running)
  threa-harnessd watch-unarchived [--tmux <session>] [--dry-run]
  threa-harnessd boot-resume [--tmux <session>] [--dry-run]
  threa-harnessd install-watch [--tmux <session>]
  threa-harnessd install-boot-resume [--tmux <session>]
  threa-harnessd reconnect <runtime-session-id> --root-stream-id <stream-id> [--force]
  threa-harnessd adopt <runtime-session-id> --root-stream-id <stream-id>
      [--cwd <path>] [--name <name>] [--claude-session-id <uuid>] [--tmux <session>]
      [--dry-run] [--force] [--no-yolo | --yolo]
  threa-harnessd stop <agent-id-or-name>
  threa-harnessd kick <agent-id-or-name-or-runtime-session-id>
  threa-harnessd clear <agent-id-or-name-or-runtime-session-id>
      (kill the pane and start a FRESH conversation on the same scratchpad; opt-in only, never automatic)
  threa-harnessd done <agent-id-or-name-or-runtime-session-id> --root-stream-id <stream-id> [--claim-file <path>]
      (commit, push, remove the worktree and end the Threa link; opt-in only; the claim file is the /done command to drive)
  threa-harnessd interrupt <agent-id-or-name>
  threa-harnessd steer <agent-id-or-name> [follow-up text]
  threa-harnessd keys <agent-id-or-name> <tmux send-keys tokens...>
  threa-harnessd attach <agent-id-or-name>
  threa-harnessd suspend [<agent-id-or-name>] [--idle-minutes <n>] [--dry-run]
      (wind idle Claude sessions down, keeping the row and the window; a queued turn resumes them)
  threa-harnessd hold <agent-id-or-name> [--minutes <n>]   (keep the idle sweep off a session waiting on a timer or a background subagent)
  threa-harnessd unhold <agent-id-or-name>
  threa-harnessd resolve [<agent-id-or-name-or-runtime-session-id>]
  threa-harnessd backfill-identities [--dry-run]  (record the identity two sources already agree on)
  threa-harnessd tombstone [--dry-run]           (retire rows whose worktree is gone and whose scratchpad is archived)
  threa-harnessd doctor
  threa-harnessd runtimes   (JSON list of spawnable runtimes installed here: value, label, description=binary path)

Environment:
  THREA_HARNESSD_IDLE_SUSPEND=0   (turn the idle sweep off for the whole daemon; 0/off/false/no)
  THREA_HARNESSD_SCRATCH_ROOT=<dir>   (where watch-unarchived makes a folder for each session Threa asks it to start; default ~/.threa/scratch)

Examples:
  threa-harnessd spawn pi --name explore-long-chat-perf --branch explore/long-chat-perf
  threa-harnessd spawn claude --name fix-sidebar --branch fix/sidebar --model opus --thinking high
  threa-harnessd up --dry-run
  threa-harnessd watch-unarchived --tmux threa-agents
  threa-harnessd install-watch
  threa-harnessd do spawn a pi agent for long chat performance
  threa-harnessd kick fix-sidebar
  threa-harnessd suspend --dry-run
  threa-harnessd hold fix-sidebar --minutes 90
  threa-harnessd interrupt fix-sidebar
  threa-harnessd steer fix-sidebar "also update the tests"
  threa-harnessd keys fix-sidebar /compact Enter
  threa-harnessd adopt ccs-3ea859c21682385b --root-stream-id stream_01KY... --dry-run
`)
  process.exit(0)
}

export function now(): string {
  return new Date().toISOString()
}

export function parseFlags(args: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {}
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (!arg.startsWith("--")) die(`unexpected argument: ${arg}`)
    const key = arg.slice(2)
    const next = args[i + 1]
    if (!next || next.startsWith("--")) {
      flags[key] = true
    } else {
      flags[key] = next
      i += 1
    }
  }
  return flags
}

export function stringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const value = flags[key]
  if (typeof value === "string" && value.trim()) return value.trim()
  return undefined
}

export function boolFlag(flags: Record<string, string | boolean>, key: string): boolean {
  return flags[key] === true
}

export function defaultRepo(): string {
  const configured = process.env.THREA_HARNESSD_REPO
  if (configured) return resolve(configured)
  const result = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], { stdout: "pipe", stderr: "pipe" })
  if (result.exitCode === 0) return result.stdout.toString().trim()
  return process.cwd()
}

export function normalizeName(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/['"]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
  return slug || `agent-${Date.now()}`
}

export function inferBranch(name: string, text?: string): string {
  const lower = text?.toLowerCase() ?? ""
  if (lower.includes("fix")) return `fix/${name.replace(/^fix-/, "")}`
  if (lower.includes("refactor")) return `refactor/${name.replace(/^refactor-/, "")}`
  return `explore/${name.replace(/^explore-/, "")}`
}

export function parseResume(args: string[]): ResumeOptions {
  const flags = parseFlags(args)
  if (Object.keys(flags).some((key) => key === "force" || key.startsWith("force="))) {
    die("--force was removed; revival never launches archived or inaccessible scratchpads")
  }
  return {
    tmux: stringFlag(flags, "tmux"),
    dryRun: boolFlag(flags, "dry-run"),
    recreateWorktree: boolFlag(flags, "recreate-worktree"),
  }
}

export function parseReconnect(args: string[]): ReconnectOptions {
  const runtimeSessionId = args.shift()
  if (!runtimeSessionId || runtimeSessionId.startsWith("--")) die("reconnect requires a runtime session id")
  let rootStreamId: string | undefined
  let force = false
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === "--force") {
      if (force) die("reconnect accepts --force exactly once")
      force = true
      continue
    }
    if (arg === "--root-stream-id") {
      if (rootStreamId) die("reconnect accepts --root-stream-id exactly once")
      const value = args[++index]
      if (!value || value.startsWith("--")) die("reconnect requires --root-stream-id <stream-id>")
      rootStreamId = value
      continue
    }
    die(`unexpected reconnect argument: ${arg}`)
  }
  if (!rootStreamId) die("reconnect requires --root-stream-id <stream-id>")
  return { runtimeSessionId, rootStreamId, force }
}

export function parseDone(args: string[]): DoneRequest {
  const ref = args.shift()
  if (!ref || ref.startsWith("--")) die("done requires an agent id, name, or runtime session id")
  const flags = parseFlags(args)
  for (const key of Object.keys(flags)) {
    if (key !== "root-stream-id" && key !== "claim-file") die(`unexpected done argument: --${key}`)
  }
  const claimFile = stringFlag(flags, "claim-file")
  return {
    ref,
    rootStreamId: stringFlag(flags, "root-stream-id") ?? die("done requires --root-stream-id <stream-id>"),
    ...(claimFile ? { claimFile } : {}),
  }
}

export function parseAdopt(args: string[]): AdoptOptions {
  const runtimeSessionId = args.shift()
  if (!runtimeSessionId || runtimeSessionId.startsWith("--")) die("adopt requires a runtime session id")
  const flags = parseFlags(args)
  for (const key of Object.keys(flags)) {
    if (!ADOPT_FLAGS.has(key)) die(`unexpected adopt argument: --${key}`)
  }
  const cwd = stringFlag(flags, "cwd")
  const yolo = boolFlag(flags, "yolo")
  const noYolo = boolFlag(flags, "no-yolo")
  if (yolo && noYolo) die("adopt accepts --yolo or --no-yolo, not both")
  return {
    runtimeSessionId,
    rootStreamId: stringFlag(flags, "root-stream-id") ?? die("adopt requires --root-stream-id <stream-id>"),
    cwd: cwd ? resolve(cwd) : undefined,
    name: stringFlag(flags, "name"),
    claudeSessionId: stringFlag(flags, "claude-session-id"),
    tmux: stringFlag(flags, "tmux"),
    dryRun: boolFlag(flags, "dry-run"),
    force: boolFlag(flags, "force"),
    noYolo: noYolo || undefined,
    yolo: yolo || undefined,
  }
}

const ADOPT_FLAGS = new Set([
  "root-stream-id",
  "cwd",
  "name",
  "claude-session-id",
  "tmux",
  "dry-run",
  "force",
  "no-yolo",
  "yolo",
])

export function parseBackfill(args: string[]): { dryRun: boolean } {
  const flags = parseFlags(args)
  for (const key of Object.keys(flags)) {
    if (key !== "dry-run") die(`unexpected backfill-identities argument: --${key}`)
  }
  return { dryRun: boolFlag(flags, "dry-run") }
}

export function parseTombstone(args: string[]): { dryRun: boolean } {
  const flags = parseFlags(args)
  for (const key of Object.keys(flags)) {
    if (key !== "dry-run") die(`unexpected tombstone argument: --${key}`)
  }
  return { dryRun: boolFlag(flags, "dry-run") }
}

export interface SuspendRequest {
  ref?: string
  dryRun: boolean
  idleMinutes: number
}

export const DEFAULT_SUSPEND_IDLE_MINUTES = 90

export function parseSuspend(args: string[]): SuspendRequest {
  const rest = [...args]
  const ref = rest[0]?.startsWith("--") ? undefined : rest.shift()
  const flags = parseFlags(rest)
  for (const key of Object.keys(flags)) {
    if (key !== "dry-run" && key !== "idle-minutes") die(`unexpected suspend argument: --${key}`)
  }
  return {
    ref,
    dryRun: boolFlag(flags, "dry-run"),
    idleMinutes: parseMinutes(stringFlag(flags, "idle-minutes"), DEFAULT_SUSPEND_IDLE_MINUTES, "idle-minutes"),
  }
}

export const DEFAULT_SUSPEND_HOLD_MINUTES = 60

export function parseHold(args: string[]): { ref: string; minutes: number } {
  const rest = [...args]
  const ref = rest.shift()
  if (!ref || ref.startsWith("--")) die("hold requires an agent id, name, or runtime session id")
  const flags = parseFlags(rest)
  for (const key of Object.keys(flags)) {
    if (key !== "minutes") die(`unexpected hold argument: --${key}`)
  }
  return { ref, minutes: parseMinutes(stringFlag(flags, "minutes"), DEFAULT_SUSPEND_HOLD_MINUTES, "minutes") }
}

function parseMinutes(value: string | undefined, fallback: number, flag: string): number {
  if (value === undefined) return fallback
  const minutes = Number(value)
  if (!Number.isFinite(minutes) || minutes < 0) die(`--${flag} takes a non-negative number of minutes`)
  return minutes
}

export function parseResolve(args: string[]): string | undefined {
  const ref = args.shift()
  if (ref?.startsWith("--")) die(`unexpected resolve argument: ${ref}`)
  if (args.length > 0) die(`unexpected resolve argument: ${args[0]}`)
  return ref
}

export function parseSpawn(args: string[]): SpawnOptions {
  const runtime = args.shift()
  if (!isRuntimeKind(runtime)) {
    die(`spawn requires runtime: ${SPAWN_RUNTIMES.map((def) => def.kind).join(" or ")}`)
  }
  const flags = parseFlags(args)
  const name = stringFlag(flags, "name")
  if (!name) die("spawn requires --name")
  const cwd = stringFlag(flags, "cwd")
  if (cwd !== undefined) {
    const conflicting = (["repo", "branch", "base"] as const).filter((flag) => flags[flag] !== undefined)
    if (conflicting.length > 0) {
      die(`--cwd provisions nothing, so it cannot be combined with ${conflicting.map((f) => `--${f}`).join(", ")}`)
    }
  }
  const attach = stringFlag(flags, "attach")
  const anchor = stringFlag(flags, "anchor")
  if (attach && !anchor) die("--attach requires --anchor <anchor-id>")
  if (anchor && !attach) die("--anchor requires --attach <root-stream-id>")
  const briefFile = stringFlag(flags, "brief-file")
  if (briefFile && !attach) die("--brief-file requires --attach")
  const claimFile = stringFlag(flags, "claim-file")
  if (claimFile && !attach) die("--claim-file requires --attach")
  const thinking = stringFlag(flags, "thinking")?.toLowerCase()
  const levels = runtimeDefinition(runtime).thinkingLevels
  if (thinking && !levels.includes(thinking)) die(`--thinking for ${runtime} must be one of: ${levels.join(", ")}`)
  const model = modelArgument(stringFlag(flags, "model"))
  const linked = parseLinkedSpawn(flags, { cwd, attach })

  return {
    runtime,
    name: normalizeName(name),
    branch: stringFlag(flags, "branch"),
    base: stringFlag(flags, "base"),
    ...(cwd !== undefined ? { cwd: resolve(cwd) } : { repo: resolve(stringFlag(flags, "repo") ?? defaultRepo()) }),
    profile: stringFlag(flags, "profile"),
    model,
    ...(thinking ? { thinking } : {}),
    tmux: stringFlag(flags, "tmux"),
    skipSetup: boolFlag(flags, "skip-setup"),
    noRemote: boolFlag(flags, "no-remote"),
    noRegister: boolFlag(flags, "no-register"),
    noAutoAccept: boolFlag(flags, "no-auto-accept"),
    noYolo: boolFlag(flags, "no-yolo"),
    ...(attach && anchor ? { attach: { rootStreamId: attach, anchorId: anchor } } : {}),
    ...(linked ? { linked } : {}),
    ...(briefFile ? { briefFile } : {}),
    ...(claimFile ? { claimFile } : {}),
  }
}

const LINKED_SPAWN_FLAGS = ["instance-id", "runtime-session-id", "root-stream-id"] as const

function parseLinkedSpawn(
  flags: Record<string, string | boolean>,
  given: { cwd?: string; attach?: string }
): SpawnOptions["linked"] {
  const present = LINKED_SPAWN_FLAGS.filter((flag) => flags[flag] !== undefined)
  if (present.length === 0) return undefined
  const [instanceId, runtimeSessionId, rootStreamId] = LINKED_SPAWN_FLAGS.map((flag) => stringFlag(flags, flag))
  if (!instanceId || !runtimeSessionId || !rootStreamId) {
    die(`${LINKED_SPAWN_FLAGS.map((flag) => `--${flag}`).join(", ")} go together, each with a value`)
  }
  if (given.cwd === undefined) die("a spawn linked to an existing session needs --cwd <path>")
  if (given.attach) die("--attach cannot be combined with a spawn linked to an existing session")
  return { instanceId, runtimeSessionId, rootStreamId }
}

function modelArgument(model: string | undefined): string | undefined {
  if (model?.startsWith("-")) die(`--model must name a model, not an option: ${model}`)
  return model
}

export function spawnCommandLine(options: SpawnOptions): string[] {
  const command = ["threa-harnessd", "spawn", options.runtime, "--name", options.name]
  if (options.branch) command.push("--branch", options.branch)
  if (options.base) command.push("--base", options.base)
  if (options.repo) command.push("--repo", options.repo)
  if (options.cwd) command.push("--cwd", options.cwd)
  if (options.profile) command.push("--profile", options.profile)
  const model = modelArgument(options.model)
  if (model) command.push("--model", model)
  if (options.thinking) command.push("--thinking", options.thinking)
  if (options.tmux) command.push("--tmux", options.tmux)
  if (options.skipSetup) command.push("--skip-setup")
  if (options.noRemote) command.push("--no-remote")
  if (options.noRegister) command.push("--no-register")
  if (options.noAutoAccept) command.push("--no-auto-accept")
  if (options.noYolo) command.push("--no-yolo")
  if (options.linked) {
    command.push(
      "--instance-id",
      options.linked.instanceId,
      "--runtime-session-id",
      options.linked.runtimeSessionId,
      "--root-stream-id",
      options.linked.rootStreamId
    )
  }
  return command
}
