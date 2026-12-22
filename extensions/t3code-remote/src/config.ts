import { existsSync, readFileSync } from "node:fs"
import { homedir, userInfo } from "node:os"
import { join } from "node:path"
import {
  loadConfig,
  sanitizeId,
  writeFileAtomic,
  type ConnectorIdentity,
  type LoadConfigInput,
  type RawConfig,
  type RemoteSessionConfig,
} from "@threahq/remote-session"
import type { ModelOption, ModelSelection } from "./t3-client"

export const DEFAULT_T3_URL = "http://127.0.0.1:3773"

export const T3_ACCESS_MODES = ["approval-required", "auto-accept-edits", "auto", "full-access"] as const
export type T3Access = (typeof T3_ACCESS_MODES)[number]

export interface T3Install {
  configDir: string
  configPath: string
  workDir: string
  logDir: string
  tokenPath: string
  serviceName: string
  unitPath: string
  /** The waker's unit: it starts the connector's unit again after it hibernated on an archived scratchpad. */
  wakeServiceName: string
  wakeUnitPath: string
  /** The template unit that runs one started session; its instance name is the session's `runtimeSessionId`. */
  sessionServiceName: string
  sessionUnitPath: string
  /** One directory per started session, holding its record, state and logs. */
  sessionsDir: string
  /** The model new threads last launched on, shared by every T3 connector of the account. */
  lastModelPath: string
  /** The account's main connector's state: an install from before the record above has its last-used model only there. */
  accountStatePath: string
  envFile: string
  identity: ConnectorIdentity
}

/** A connector's state file, in its work directory. */
export const THREAD_STATE_FILE = "threads.json"

/**
 * Paths under `homeDir`, which defaults to `$HOME`. State shared across connectors defaults to the account's home
 * instead: per-topic units each override `HOME`, and all of them must find it.
 */
export function t3Install(homeDir?: string): T3Install {
  const home = homeDir ?? homedir()
  const configDir = join(home, ".threa", "t3code-remote")
  const sharedDir = join(homeDir ?? userInfo().homedir, ".threa", "t3code-remote")
  const serviceName = "threa-t3code-remote.service"
  const wakeServiceName = "threa-t3code-wake.service"
  const sessionServiceName = sessionUnitName("")
  const unitDir = join(home, ".config", "systemd", "user")
  return {
    configDir,
    configPath: join(configDir, "config.json"),
    workDir: join(configDir, "work"),
    logDir: join(configDir, "log"),
    tokenPath: join(configDir, "token.json"),
    serviceName,
    unitPath: join(unitDir, serviceName),
    wakeServiceName,
    wakeUnitPath: join(unitDir, wakeServiceName),
    sessionServiceName,
    sessionUnitPath: join(unitDir, sessionServiceName),
    sessionsDir: join(sharedDir, "sessions"),
    lastModelPath: join(sharedDir, "last-model.json"),
    accountStatePath: join(sharedDir, "work", THREAD_STATE_FILE),
    envFile: join(home, ".config", "threa", "t3code-remote.env"),
    identity: {
      idPrefix: "t3",
      sessionIdPrefix: "t3s",
      displayNamePrefix: "T3 Code",
      configPathHint: join(configDir, "config.json"),
    },
  }
}

/** A session the server started for a scratchpad, as the waker records it for the template unit's process. */
export interface SessionRecord {
  instanceId: string
  runtimeSessionId: string
  rootStreamId: string
  /** When the waker started the session's unit, so a restarted waker still knows how long it has been coming up. */
  startedAt: string
  /** The model picked for the scratchpad, as the waker resolved it; absent when none was picked. */
  model?: ModelSelection
}

function isModelOption(option: unknown): option is ModelOption {
  const { id, value } = (option ?? {}) as { id?: unknown; value?: unknown }
  return typeof id === "string" && (typeof value === "string" || typeof value === "boolean")
}

export function modelSelectionOf(value: unknown): ModelSelection | undefined {
  const { instanceId, model, options } = (value ?? {}) as { instanceId?: unknown; model?: unknown; options?: unknown }
  if (typeof instanceId !== "string" || typeof model !== "string") return undefined
  const kept = Array.isArray(options) ? options.filter(isModelOption) : []
  return { instanceId, model, ...(kept.length > 0 ? { options: kept } : {}) }
}

export const SESSION_RECORD_FILE = "session.json"

export function sessionUnitName(runtimeSessionId: string): string {
  return `threa-t3code-session@${runtimeSessionId}.service`
}

function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 64 && sanitizeId(value) === value
}

/** The id names a directory and a unit instance, so anything outside the id alphabet is refused. */
export function sessionDir(install: T3Install, runtimeSessionId: string): string {
  if (!isId(runtimeSessionId)) throw new Error(`Invalid session id ${JSON.stringify(runtimeSessionId)}`)
  return join(install.sessionsDir, runtimeSessionId)
}

export function writeSessionRecord(install: T3Install, record: SessionRecord): void {
  if (!isId(record.instanceId)) throw new Error(`Invalid instance id ${JSON.stringify(record.instanceId)}`)
  const path = join(sessionDir(install, record.runtimeSessionId), SESSION_RECORD_FILE)
  writeFileAtomic(path, `${JSON.stringify(record)}\n`)
}

export function readSessionRecord(install: T3Install, runtimeSessionId: string): SessionRecord | undefined {
  const path = join(sessionDir(install, runtimeSessionId), SESSION_RECORD_FILE)
  const raw = readJsonFile(path)
  if (!raw) return undefined
  const rootStreamId = str(raw.rootStreamId)
  const startedAt = str(raw.startedAt)
  const model = raw.model === undefined ? undefined : modelSelectionOf(raw.model)
  if (
    !isId(raw.instanceId) ||
    raw.runtimeSessionId !== runtimeSessionId ||
    !rootStreamId ||
    !startedAt ||
    Number.isNaN(Date.parse(startedAt)) ||
    (raw.model !== undefined && !model)
  ) {
    throw new Error(
      `Could not read ${path}: expected instanceId, runtimeSessionId ${runtimeSessionId}, rootStreamId, startedAt and an optional model`
    )
  }
  return { instanceId: raw.instanceId, runtimeSessionId, rootStreamId, startedAt, ...(model ? { model } : {}) }
}

export interface T3Settings {
  url: string
  /** Threads launch into this T3 project; unset, each launches in its own scratch folder. */
  projectId?: string
  /** The OAuth consent ceiling a freshly minted token asks for. */
  access: T3Access
  /** Mint (and re-mint on a 401) the token through the local `t3` CLI instead of a manual `threa-t3code login`. */
  autoLogin: boolean
}

export interface T3RemoteConfig extends RemoteSessionConfig {
  t3: T3Settings
  install: T3Install
  /** The systemd unit running this connector (`THREA_T3CODE_UNIT`). When set, an archived scratchpad stops and disables it. */
  systemdUnit?: string
  /**
   * The process runs one session the server started (`THREA_T3CODE_SESSION`, pinned by the template unit): it only
   * resumes that link, its unit is never enabled, and the server ending the link removes the session for good.
   */
  startedSession?: true
  /** The started session's picked model: used while its own state has none, ahead of the machine's last-used one. */
  startedModel?: ModelSelection
}

export interface T3RawConfig extends RawConfig {
  t3Url?: unknown
  t3ProjectId?: unknown
  t3Access?: unknown
  t3AutoLogin?: unknown
}

export type LoadT3ConfigResult = { config: T3RemoteConfig } | { error: string }

function bool(value: unknown): boolean | undefined {
  if (value === undefined || typeof value === "boolean") return value ?? false
  const lowered = str(value)?.toLowerCase() ?? ""
  if (["1", "true", "yes", "on"].includes(lowered)) return true
  if (["0", "false", "no", "off"].includes(lowered)) return false
  return undefined
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

/** Absent is undefined; a damaged file throws rather than reading as empty. */
export function readJsonFile(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"))
  } catch (error) {
    throw new Error(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error(`Could not read ${path}: expected a JSON object`)
  return parsed as Record<string, unknown>
}

export function parseAccess(value: unknown): T3Access | undefined {
  const access = str(value)
  return T3_ACCESS_MODES.find((mode) => mode === access)
}

/** The T3 side of the config alone, which `threa-t3code login` needs before any Threa key exists. */
export function loadT3Settings(
  env: LoadConfigInput["env"],
  file: T3RawConfig = {}
): { settings: T3Settings } | { error: string } {
  const rawAccess = str(env.T3CODE_ACCESS) ?? str(file.t3Access)
  const access = rawAccess === undefined ? "full-access" : parseAccess(rawAccess)
  if (!access) return { error: `Invalid t3Access: expected one of ${T3_ACCESS_MODES.join(", ")}.` }
  const projectId = str(env.T3CODE_PROJECT_ID) ?? str(file.t3ProjectId)
  const autoLogin = bool(str(env.T3CODE_AUTO_LOGIN) ?? file.t3AutoLogin)
  if (autoLogin === undefined) return { error: "Invalid t3AutoLogin: expected true or false." }
  return {
    settings: {
      url: (str(env.T3CODE_URL) ?? str(file.t3Url) ?? DEFAULT_T3_URL).replace(/\/$/, ""),
      ...(projectId === undefined ? {} : { projectId }),
      access,
      autoLogin,
    },
  }
}

export function loadT3Config(input: LoadConfigInput & { file?: T3RawConfig; install: T3Install }): LoadT3ConfigResult {
  const sessionId = str(input.env.THREA_T3CODE_SESSION)
  if (sessionId !== undefined) return loadStartedSessionConfig(input, sessionId)
  const { install } = input
  const result = loadConfig(input, install.identity)
  if ("error" in result) return result
  const t3 = loadT3Settings(input.env, input.file)
  if ("error" in t3) return t3
  const systemdUnit = str(input.env.THREA_T3CODE_UNIT)
  return {
    config: {
      ...result.config,
      localCwd: install.workDir,
      t3: t3.settings,
      install,
      ...(systemdUnit === undefined ? {} : { systemdUnit }),
    },
  }
}

function loadStartedSessionConfig(
  input: LoadConfigInput & { file?: T3RawConfig; install: T3Install },
  runtimeSessionId: string
): LoadT3ConfigResult {
  let record: SessionRecord | undefined
  let dir: string
  try {
    dir = sessionDir(input.install, runtimeSessionId)
    record = readSessionRecord(input.install, runtimeSessionId)
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
  if (!record) return { error: `No session record in ${dir}.` }
  const install = { ...input.install, workDir: dir, logDir: dir }
  const loaded = loadT3Config({ ...input, env: { ...input.env, THREA_T3CODE_SESSION: undefined }, cwd: dir, install })
  if ("error" in loaded) return loaded
  const { projectId: _machineProject, ...t3 } = loaded.config.t3
  return {
    config: {
      ...loaded.config,
      t3,
      instanceId: record.instanceId,
      runtimeSessionId: record.runtimeSessionId,
      expectedRootStreamId: record.rootStreamId,
      coldStartIfArchived: "wait",
      coldStartIfMissing: "error",
      delegations: false,
      e2e: false,
      startedSession: true,
      ...(record.model ? { startedModel: record.model } : {}),
    },
  }
}
