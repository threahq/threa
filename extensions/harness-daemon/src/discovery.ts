import { basename } from "node:path"
import { hostname } from "node:os"
import { realpathSync } from "node:fs"
import { readHarnessLinks, type HarnessLink } from "@threahq/harness-client"
import { identityRecordsFor, readMintedIdentities, type MintedIdentity } from "./identity-store"
import { output } from "./shell"
import { deriveClaudeRuntimeIdentity, readThreaChannelConfig, sanitizeId } from "./spawners"
import type { ManagedAgent, RuntimeModelChoice, ThreaChannelConfig } from "./types"

export interface LocalTmuxPane {
  sessionName: string
  windowName: string
  windowId: string
  paneId: string
  panePid: number
  cwd: string
  startCommand: string
}

export interface ClaudeChannelLaunch {
  runtimeSessionId?: string
  instanceId?: string
  name?: string
  mcpConfig?: string
  skipPermissions: boolean
}

export interface ClaudeLaunch {
  executable: string
  name?: string
  resumeSessionId?: string
  channel: string
  mcpConfig?: string
  settings?: string
  autocompact?: string
  skipPermissions: boolean
  choice: RuntimeModelChoice
  environment: Array<{ name: string; value: string }>
}

export interface PiLaunch {
  executable: string
  sessionId: string
  choice: RuntimeModelChoice
  environment: Array<{ name: string; value: string }>
}

const CLAUDE_ENVIRONMENT = new Set([
  "THREA_API_KEY",
  "THREA_INSTANCE_ID",
  "THREA_RUNTIME_SESSION_ID",
  "THREA_DISPLAY_NAME",
  "THREA_DEFAULT_LABEL",
  "THREA_HARNESSD_ENTRYPOINT",
  "THREA_HARNESSD_BUN_BIN",
  "THREA_E2E_KEY_STORE",
  "THREA_E2E_KEY_SCOPE",
  "THREA_E2E_KEY_DIR",
  "THREA_BIK_PATH",
  "THREA_COLD_START_IF_ARCHIVED",
  "THREA_COLD_START_IF_MISSING",
  "THREA_EXPECTED_ROOT_STREAM_ID",
  "THREA_CONFIG",
])
const PI_ENVIRONMENT = new Set([
  "THREA_HARNESSD_ENTRYPOINT",
  "THREA_HARNESSD_BUN_BIN",
  "THREA_E2E_KEY_STORE",
  "THREA_INSTANCE_ID",
  "THREA_RUNTIME_SESSION_ID",
  "THREA_COLD_START_IF_MISSING",
  "THREA_EXPECTED_ROOT_STREAM_ID",
])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const THREA_STARTED_SESSION_ID_RE = /^brss_[0-9A-HJKMNP-TV-Z]{26}$/

function isPiSessionId(value: string): boolean {
  return UUID_RE.test(value) || THREA_STARTED_SESSION_ID_RE.test(value)
}

function strictShellWords(input: string): string[] | undefined {
  const words: string[] = []
  let word = ""
  let quote: "'" | '"' | undefined
  let started = false

  for (let index = 0; index < input.trim().length; index += 1) {
    const char = input.trim()[index]!
    if (quote === "'") {
      if (char === quote) quote = undefined
      else word += char
      started = true
      continue
    }
    if (quote === '"') {
      if (char === quote) quote = undefined
      else if (char === "\\") {
        const next = input.trim()[index + 1]
        if (next && '$`"\\'.includes(next)) word += input.trim()[++index]!
        else word += char
      } else {
        if (char === "$" || char === "`") return undefined
        word += char
      }
      started = true
      continue
    }
    if (char === "\\") {
      const next = input.trim()[++index]
      if (!next || next === "\n") return undefined
      word += next
      started = true
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started) {
        words.push(word)
        word = ""
        started = false
      }
      continue
    }
    if ("$`*?[]{};|&<>".includes(char) || (char === "~" && !started)) return undefined
    word += char
    started = true
  }

  if (quote) return undefined
  if (started) words.push(word)
  return words
}

function strictLaunchWords(command: string): string[] | undefined {
  const firstPass = strictShellWords(command)
  if (!firstPass) return undefined
  if (firstPass.length !== 1 || !/\s/.test(firstPass[0]!)) return firstPass
  return strictShellWords(firstPass[0]!)
}

function permissiveShellWords(input: string): string[] | undefined {
  const words: string[] = []
  let word = ""
  let quote: "'" | '"' | undefined
  let escaped = false
  let started = false

  for (const char of input.trim()) {
    if (escaped) {
      word += char
      escaped = false
      started = true
      continue
    }
    if (char === "\\" && quote !== "'") {
      escaped = true
      started = true
      continue
    }
    if (quote) {
      if (char === quote) quote = undefined
      else word += char
      started = true
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started) {
        words.push(word)
        word = ""
        started = false
      }
      continue
    }
    word += char
    started = true
  }

  if (quote || escaped) return undefined
  if (started) words.push(word)
  return words
}

function permissiveLaunchWords(command: string): string[] | undefined {
  const firstPass = permissiveShellWords(command)
  if (!firstPass) return undefined
  if (firstPass.length !== 1 || !/\s/.test(firstPass[0]!)) return firstPass
  return permissiveShellWords(firstPass[0]!)
}

function parseAssignment(word: string): { name: string; value: string } | undefined {
  const match = word.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s)
  return match ? { name: match[1]!, value: match[2]! } : undefined
}

export function parsePiLaunch(command: string): PiLaunch | undefined {
  const words = strictLaunchWords(command)
  if (!words?.length) return undefined

  let index = 0
  const environment: PiLaunch["environment"] = []
  const names = new Set<string>()
  if (basename(words[index]!) === "env") {
    index += 1
    while (index < words.length) {
      const assignment = parseAssignment(words[index]!)
      if (!assignment) break
      if (
        !PI_ENVIRONMENT.has(assignment.name) ||
        names.has(assignment.name) ||
        !assignment.value ||
        /[$`*?[\]{};|&<>]/.test(assignment.value)
      )
        return undefined
      names.add(assignment.name)
      environment.push(assignment)
      index += 1
    }
  } else if (parseAssignment(words[index]!)) {
    return undefined
  }

  const executable = words[index++]
  if (!executable || basename(executable) !== "pi") return undefined
  if (words[index++] !== "--session-id") return undefined
  const sessionId = words[index++]
  if (!sessionId || !isPiSessionId(sessionId)) return undefined
  const choice: RuntimeModelChoice = {}
  while (index < words.length) {
    const option = words[index++]
    const value = words[index++]
    if (option === "--model") {
      if (choice.model || !value || value.startsWith("-")) return undefined
      choice.model = value
    } else if (option === "--thinking") {
      if (choice.thinking || !value || value.startsWith("-")) return undefined
      choice.thinking = value
    } else return undefined
  }
  const runtimeIdentity = environment.find(({ name }) => name === "THREA_RUNTIME_SESSION_ID")?.value
  if (runtimeIdentity && runtimeIdentity !== sessionId) return undefined
  return { executable, sessionId, choice, environment }
}

function isLaunchFilePath(value: string | undefined): value is string {
  return !!value && !value.startsWith("-") && !/^[{[]/.test(value.trim())
}

export function parseClaudeLaunch(command: string): ClaudeLaunch | undefined {
  const words = strictLaunchWords(command)
  if (!words?.length) return undefined
  let index = 0
  const environment: ClaudeLaunch["environment"] = []
  const environmentNames = new Set<string>()
  if (basename(words[index]!) === "env") {
    index += 1
    while (index < words.length) {
      const assignment = parseAssignment(words[index]!)
      if (!assignment) break
      if (
        !CLAUDE_ENVIRONMENT.has(assignment.name) ||
        environmentNames.has(assignment.name) ||
        (assignment.name === "THREA_API_KEY" ? assignment.value !== "" : !assignment.value) ||
        /[$`*?[\]{};|&<>]/.test(assignment.value)
      )
        return undefined
      environmentNames.add(assignment.name)
      environment.push(assignment)
      index += 1
    }
  } else if (parseAssignment(words[index]!)) return undefined

  const executable = words[index++]
  if (!executable || basename(executable) !== "claude") return undefined
  let name: string | undefined
  let resumeSessionId: string | undefined
  let channel: string | undefined
  let mcpConfig: string | undefined
  let settings: string | undefined
  let autocompact: string | undefined
  let skipPermissions = false
  const choice: RuntimeModelChoice = {}
  while (index < words.length) {
    const option = words[index++]!
    if (option === "--" || option.includes("=")) return undefined
    if (option === "--resume") {
      const value = words[index++]
      if (resumeSessionId || !value || !UUID_RE.test(value)) return undefined
      resumeSessionId = value
    } else if (option === "--name") {
      const value = words[index++]
      if (name || !value?.match(/^threa\.[A-Za-z0-9_-]+$/)) return undefined
      name = value
    } else if (option === "--dangerously-load-development-channels") {
      const value = words[index++]
      if (channel || !value?.match(/^server:[A-Za-z0-9_-]+$/)) return undefined
      channel = value.slice("server:".length)
    } else if (option === "--dangerously-skip-permissions") {
      if (skipPermissions) return undefined
      skipPermissions = true
    } else if (option === "--mcp-config") {
      const value = words[index++]
      if (mcpConfig || !isLaunchFilePath(value)) return undefined
      mcpConfig = value
    } else if (option === "--settings") {
      const value = words[index++]
      if (settings || !isLaunchFilePath(value)) return undefined
      settings = value
    } else if (option === "--autocompact") {
      const value = words[index++]
      if (autocompact || !value?.match(/^(auto|\d+[km]?)$/i)) return undefined
      autocompact = value
    } else if (option === "--model") {
      const value = words[index++]
      if (choice.model || !value || value.startsWith("-")) return undefined
      choice.model = value
    } else if (option === "--effort") {
      const value = words[index++]
      if (choice.thinking || !value || value.startsWith("-")) return undefined
      choice.thinking = value
    } else return undefined
  }
  return channel
    ? {
        executable,
        name,
        resumeSessionId,
        channel,
        mcpConfig,
        settings,
        autocompact,
        skipPermissions,
        choice,
        environment,
      }
    : undefined
}

export function findLocalPiPane(
  runtimeSessionId: string,
  panes: LocalTmuxPane[] = listLocalTmuxPanes()
): LocalTmuxPane | undefined {
  const matches = panes.filter((pane) => parsePiLaunch(pane.startCommand)?.sessionId === runtimeSessionId)
  if (matches.length > 1) {
    throw new Error(
      `multiple live standalone Pi panes match ${runtimeSessionId}: ${matches.map((pane) => pane.paneId).join(", ")}`
    )
  }
  return matches[0]
}

export function parseClaudeChannelLaunch(command: string): ClaudeChannelLaunch | undefined {
  const words = permissiveLaunchWords(command)
  if (!words || words.length === 0) return undefined

  let index = 0
  if (basename(words[index]!) === "env") index += 1

  let runtimeSessionId: string | undefined
  let instanceId: string | undefined
  while (index < words.length) {
    const assignment = parseAssignment(words[index]!)
    if (!assignment) break
    if (assignment.name === "THREA_RUNTIME_SESSION_ID") {
      runtimeSessionId = sanitizeId(assignment.value).slice(0, 64)
    }
    if (assignment.name === "THREA_INSTANCE_ID") instanceId = sanitizeId(assignment.value).slice(0, 64)
    index += 1
  }

  if (index >= words.length || basename(words[index]!) !== "claude") return undefined
  index += 1

  let channel = false
  let name: string | undefined
  let mcpConfig: string | undefined
  let skipPermissions = false
  for (; index < words.length; index += 1) {
    const word = words[index]!
    if (word === "--") break
    const [option, inlineValue] = word.includes("=") ? splitOption(word) : [word, undefined]
    const value = inlineValue ?? words[index + 1]
    if (option === "--dangerously-load-development-channels" && value === "server:threa-channel") channel = true
    else if (option === "--dangerously-skip-permissions") skipPermissions = true
    else if (option === "--name" && value) name = value
    else if (option === "--mcp-config" && value && !value.startsWith("-") && !/^[{[]/.test(value.trim()))
      mcpConfig = value
  }
  return channel ? { runtimeSessionId, instanceId, name, mcpConfig, skipPermissions } : undefined
}

function splitOption(word: string): [string, string] {
  const separator = word.indexOf("=")
  return [word.slice(0, separator), word.slice(separator + 1)]
}

export function parseTmuxPanes(text: string): LocalTmuxPane[] {
  const panes: LocalTmuxPane[] = []
  for (const line of text.split("\n")) {
    if (!line) continue
    const fields = line.split("\t")
    const [dead, sessionName, windowName, windowId, paneId, panePid, cwd] = fields
    if (dead !== "0" || !sessionName || !windowName || !windowId || !paneId || !panePid || !cwd) continue
    const pid = Number(panePid)
    if (!Number.isSafeInteger(pid) || pid <= 0) continue
    panes.push({
      sessionName,
      windowName,
      windowId,
      paneId,
      panePid: pid,
      cwd,
      startCommand: fields.slice(7).join("\t"),
    })
  }
  return panes
}

export function listLocalTmuxPanes(run: typeof output = output): LocalTmuxPane[] {
  const result = run(
    [
      "tmux",
      "list-panes",
      "-a",
      "-F",
      "#{pane_dead}\t#{session_name}\t#{window_name}\t#{window_id}\t#{pane_id}\t#{pane_pid}\t#{pane_current_path}\t#{pane_start_command}",
    ],
    { allowFailure: true }
  )
  if (result.exitCode !== 0) {
    throw new Error(`could not inspect local tmux panes: ${result.stderr.trim() || `tmux exited ${result.exitCode}`}`)
  }
  return parseTmuxPanes(result.stdout)
}

export type ManagedAgentPane =
  | { status: "found"; pane: LocalTmuxPane }
  | { status: "missing" }
  | { status: "ambiguous"; reason: string }
  | { status: "unverified"; pane: LocalTmuxPane; reason: string }

export function resolveManagedAgentPane(
  agent: Pick<ManagedAgent, "runtime" | "runtimeSessionId" | "worktree" | "tmuxPaneId" | "tmuxWindowId">,
  panes: LocalTmuxPane[] = listLocalTmuxPanes(),
  config: ThreaChannelConfig = readThreaChannelConfig(),
  host = hostname(),
  links: () => HarnessLink[] = readHarnessLinks,
  identities: () => MintedIdentity[] = readMintedIdentities,
  canonical: (path: string) => string = canonicalOrRaw
): ManagedAgentPane {
  if (agent.runtimeSessionId) {
    try {
      const pane =
        agent.runtime === "pi"
          ? findLocalPiPane(agent.runtimeSessionId, panes)
          : findLocalClaudeChannelPane(agent.runtimeSessionId, panes, config, host, links, identities, canonical)
      return pane ? { status: "found", pane } : { status: "missing" }
    } catch (error) {
      return { status: "ambiguous", reason: error instanceof Error ? error.message : String(error) }
    }
  }

  if (!agent.worktree) {
    const recorded = panes.find((pane) => agent.tmuxPaneId && pane.paneId === agent.tmuxPaneId)
    return recorded
      ? {
          status: "unverified",
          pane: recorded,
          reason: `only a recycled tmux id (${agent.tmuxPaneId}) identifies this row — no runtime session or worktree recorded`,
        }
      : { status: "missing" }
  }
  const canonicalWorktree = canonical(agent.worktree)
  const otherRuntime = (pane: LocalTmuxPane) =>
    agent.runtime === "pi"
      ? Boolean(parseClaudeChannelLaunch(pane.startCommand))
      : Boolean(parsePiLaunch(pane.startCommand))
  const inWorktree = panes.filter((pane) => canonical(pane.cwd) === canonicalWorktree && !otherRuntime(pane))
  if (inWorktree.length === 1) return { status: "found", pane: inWorktree[0]! }
  if (inWorktree.length === 0) return { status: "missing" }
  const recorded = inWorktree.find(
    (pane) =>
      (agent.tmuxPaneId && pane.paneId === agent.tmuxPaneId) ||
      (agent.tmuxWindowId && pane.windowId === agent.tmuxWindowId)
  )
  return recorded
    ? { status: "found", pane: recorded }
    : {
        status: "ambiguous",
        reason: `${inWorktree.length} panes share ${agent.worktree} and none matches the recorded ids`,
      }
}

export function canonicalOrRaw(path: string, canonical: (path: string) => string = realpathSync): string {
  try {
    return canonical(path)
  } catch {
    return path
  }
}

export interface AttestedRuntime {
  worktree: string
  runtimeSessionId: string
  instanceId: string
}

export function attestedRuntimes(
  links: HarnessLink[],
  canonical: (path: string) => string = canonicalOrRaw
): AttestedRuntime[] {
  return links
    .filter((link) => link.runtimeKind === "claude-code-channel" || link.runtimeKind === "unknown")
    .map((link) => ({
      worktree: canonical(link.worktree),
      runtimeSessionId: link.runtimeSessionId,
      instanceId: link.instanceId,
    }))
}

export function ledgerIdentity(
  cwd: string,
  attested: AttestedRuntime[],
  canonical: (path: string) => string = canonicalOrRaw
): AttestedRuntime | undefined {
  const canonicalCwd = canonical(cwd)
  const matches = attested.filter((entry) => entry.worktree === canonicalCwd)
  return matches.length === 1 ? matches[0] : undefined
}

export function ledgerRuntimeSessionId(cwd: string, attested: AttestedRuntime[]): string | undefined {
  return ledgerIdentity(cwd, attested)?.runtimeSessionId
}

export type IdentitySource = "declared" | "minted" | "ledger" | "inventory" | "derived"

export interface ResolvedRuntimeIdentity {
  instanceId: string
  runtimeSessionId: string
  source: IdentitySource
}

export interface IdentityEvidence {
  declared?: { instanceId?: string; runtimeSessionId?: string }
  identities?: MintedIdentity[]
  attested?: AttestedRuntime[]
  inventory?: { instanceId?: string; runtimeSessionId?: string }
  canonical?: (path: string) => string
}

function soleMintedIdentity(
  cwd: string,
  identities: MintedIdentity[],
  canonical: (path: string) => string
): MintedIdentity | undefined {
  const records = identityRecordsFor(cwd, identities, canonical, "claude-code-channel")
  return records.length === 1 ? records[0] : undefined
}

function normalizedId(value: string): string {
  return sanitizeId(value).slice(0, 64)
}

export function resolveRuntimeIdentity(
  cwd: string,
  evidence: IdentityEvidence = {},
  config: ThreaChannelConfig = {},
  host = hostname()
): ResolvedRuntimeIdentity {
  const canonical = evidence.canonical ?? canonicalOrRaw
  const minted = evidence.identities && soleMintedIdentity(cwd, evidence.identities, canonical)
  const ledger = evidence.attested && ledgerIdentity(cwd, evidence.attested, canonical)
  const rungs: Array<[IdentitySource, { instanceId?: string; runtimeSessionId?: string }, boolean]> = [
    ["declared", evidence.declared ?? {}, true],
    ["minted", minted ?? {}, false],
    ["ledger", ledger ?? {}, false],
    ["inventory", evidence.inventory ?? {}, false],
    ["derived", deriveClaudeRuntimeIdentity(cwd, config, host), true],
  ]
  const winner = (field: "instanceId" | "runtimeSessionId") => rungs.find(([, value]) => Boolean(value[field]))!
  const [source, session, normalizeSession] = winner("runtimeSessionId")
  const [, instance, normalizeInstance] = winner("instanceId")
  return {
    instanceId: normalizeInstance ? normalizedId(instance.instanceId!) : instance.instanceId!,
    runtimeSessionId: normalizeSession ? normalizedId(session.runtimeSessionId!) : session.runtimeSessionId!,
    source,
  }
}

export function conflictingAttestations(
  cwd: string,
  attested: AttestedRuntime[],
  identities: MintedIdentity[],
  canonical: (path: string) => string = canonicalOrRaw,
  runtimeKind = "claude-code-channel"
): string[] {
  const target = canonical(cwd)
  const ids = new Set<string>()
  if (runtimeKind === "claude-code-channel") {
    for (const entry of attested) if (entry.worktree === target) ids.add(entry.runtimeSessionId)
  }
  for (const record of identityRecordsFor(cwd, identities, canonical, runtimeKind)) ids.add(record.runtimeSessionId)
  return ids.size > 1 ? [...ids] : []
}

export function runtimeIdentityFor(params: {
  cwd: string
  pane?: LocalTmuxPane
  agent?: { instanceId?: string; runtimeSessionId?: string }
  identities?: MintedIdentity[]
  attested?: AttestedRuntime[]
  config?: ThreaChannelConfig
  host?: string
  canonical?: (path: string) => string
}): ResolvedRuntimeIdentity {
  const launch = params.pane ? parseClaudeChannelLaunch(params.pane.startCommand) : undefined
  return resolveRuntimeIdentity(
    params.cwd,
    {
      declared: launch ? { instanceId: launch.instanceId, runtimeSessionId: launch.runtimeSessionId } : undefined,
      identities: params.identities ?? readMintedIdentities(),
      attested: params.attested ?? attestedRuntimes(readHarnessLinks(), params.canonical),
      inventory: params.agent,
      canonical: params.canonical,
    },
    params.config,
    params.host
  )
}

export type AgentIdentityResolver = (agent: ManagedAgent) => string | undefined

export function defaultAgentIdentityResolver(
  identities: MintedIdentity[] = readMintedIdentities(),
  attested: AttestedRuntime[] = attestedRuntimes(readHarnessLinks(), canonicalOrRaw)
): AgentIdentityResolver {
  return (agent) => {
    if (agent.runtime !== "claude" || !agent.worktree) return agent.runtimeSessionId
    const resolved = runtimeIdentityFor({ cwd: agent.worktree, agent, identities, attested, canonical: canonicalOrRaw })
    return resolved.source === "derived" ? agent.runtimeSessionId : resolved.runtimeSessionId
  }
}

function runtimeSessionIdForPane(
  pane: LocalTmuxPane,
  config: ThreaChannelConfig,
  host: string,
  attested: AttestedRuntime[],
  identities: MintedIdentity[],
  canonical: (path: string) => string
): string | undefined {
  if (!parseClaudeChannelLaunch(pane.startCommand)) return undefined
  return runtimeIdentityFor({ cwd: pane.cwd, pane, identities, attested, config, host, canonical }).runtimeSessionId
}

export function findLocalClaudeChannelPane(
  runtimeSessionId: string,
  panes: LocalTmuxPane[] = listLocalTmuxPanes(),
  config: ThreaChannelConfig = readThreaChannelConfig(),
  host = hostname(),
  links: () => HarnessLink[] = readHarnessLinks,
  identities: () => MintedIdentity[] = readMintedIdentities,
  canonical: (path: string) => string = canonicalOrRaw
): LocalTmuxPane | undefined {
  const attested = attestedRuntimes(links(), canonical)
  const records = identities()
  const matches = panes.filter(
    (pane) => runtimeSessionIdForPane(pane, config, host, attested, records, canonical) === runtimeSessionId
  )
  if (matches.length > 1) {
    throw new Error(
      `multiple live unmanaged Claude channel panes match ${runtimeSessionId}: ${matches.map((pane) => pane.paneId).join(", ")}`
    )
  }
  return matches[0]
}
