import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  E2E_KEY_SCOPES,
  E2E_KEY_STORE_KINDS,
  type E2eKeyScope,
  type E2eKeyStoreKind,
  type RuntimeKeySettings,
} from "@threahq/bot-runtime-client"

export const TRACE_MODES = ["headline", "commands"] as const
const TRACE_MODE_SET: ReadonlySet<string> = new Set(TRACE_MODES)
export type TraceMode = (typeof TRACE_MODES)[number]

export interface RemoteSessionConfig {
  baseUrl: string
  workspaceId: string
  apiKey: string
  /** Scratchpad display name: the configured prefix with the project directory appended. */
  displayName: string
  /** Applied only when session create makes a new scratchpad. Unset = no label. */
  defaultLabel?: string
  /** Recorded on the session link for a supervisor (harnessd) that reaps worktrees. Unset = the local path is not sent. */
  localCwd?: string
  /** Cold-start behavior when this identity still points at an archived scratchpad. Default: replace. */
  coldStartIfArchived?: "wait" | "replace"
  /** Cold-start behavior when this identity has no session link. Default: create. */
  coldStartIfMissing?: "create" | "error"
  /** When set by a supervisor, refuse a session link to any other scratchpad root. */
  expectedRootStreamId?: string
  /** `^[A-Za-z0-9_-]+$`, ≤64 — must satisfy the `/bot` hello schema. */
  instanceId: string
  runtimeSessionId: string
  /** Relay the runtime's tool-approval prompts into the scratchpad for remote approval. */
  permissionRelay: boolean
  /** Backstop claim-poll cadence; the `/bot` socket pushes work faster than this. */
  pollMs: number
  /**
   * Force-closes an in-flight invocation after this much inactivity; every interim send
   * or tool-approval activity resets it. Must exceed the longest single tool call, which
   * cannot heartbeat.
   */
  idleTimeoutMs: number
  /**
   * The pre-keyring single-key BIK file. While the configured key scope is empty, its key
   * is adopted so the owner's existing wraps still resolve. Unset = a per-runtime-kind
   * default under `~/.threa/`.
   */
  bikPath?: string
  /**
   * `host` (default): one E2E key for every runtime on this machine. `identity`: one per
   * bot (API key) across machines. `instance`: one per install. Changing it switches
   * keys, so the owner must re-invite the runtime to streams wrapped under the old one.
   */
  keyScope: E2eKeyScope
  /**
   * Unset uses a working OS keychain and otherwise asks rather than choosing disk;
   * `file` keeps keys at mode 0600 under `keyDir`; `keychain` fails loudly without one.
   */
  keyStore?: E2eKeyStoreKind
  /** Directory for the file key store. Default `~/.threa/e2e-keys`. */
  keyDir?: string
  /**
   * Full trace detail (real commands, file contents, outputs) on sealed turns, whose step
   * content the server cannot read. Default on; false applies `traceMode` to sealed turns
   * too. Plaintext turns never get full detail.
   */
  sealedFullTrace: boolean
  /**
   * `headline` (default) hides shell commands; `commands` shows only the Bash command,
   * never file bodies, patches or tool results. Applies to plaintext turns, and to sealed
   * turns when `sealedFullTrace` is false.
   */
  traceMode: TraceMode
  /**
   * Create the linked scratchpad end-to-end encrypted, wrapped to the owner's UIK and this
   * runtime's BIK. Requires the owner to have set up encryption. Off by default: an
   * encrypted scratchpad opts out of GAM memory extraction.
   */
  e2e?: boolean
  /**
   * Claim and run workspace delegations. Off by default: delegations are workspace-wide
   * and first-come-first-served, so only connectors explicitly opted in should race.
   */
  delegations?: boolean
}

/** Each connector picks its own prefixes (Claude Code uses cc/ccs) so two runtimes in the same directory never collide. */
export interface ConnectorIdentity {
  /** Prefix for the derived instance id (e.g. "cc"). */
  idPrefix: string
  /** Prefix for the derived runtime-session id (e.g. "ccs"). */
  sessionIdPrefix: string
  /** Human prefix for the scratchpad display name (e.g. "Claude Code"). */
  displayNamePrefix: string
  /** Where the connector reads file config from — used only in the missing-config error message. */
  configPathHint?: string
}

const UNSAFE_ID_CHARS = /[^A-Za-z0-9_-]+/g

export function sanitizeId(raw: string): string {
  return raw.replace(UNSAFE_ID_CHARS, "-").replace(/^-+|-+$/g, "")
}

/** Deterministic in `prefix` and `seed` (host + cwd), so a project directory maps back to its scratchpad across restarts without on-disk state. */
export function deriveStableId(prefix: string, seed: string): string {
  const hash = createHash("sha256").update(seed).digest("hex").slice(0, 16)
  return `${prefix}-${hash}`.slice(0, 64)
}

export function defaultDisplayName(cwd: string, prefix: string, override?: string): string {
  const effective = override?.trim() ? override.trim() : prefix
  const dir = cwd.split("/").filter(Boolean).pop() ?? "session"
  const name = `${effective} - ${dir}`
  return name.length > 100 ? name.slice(0, 100) : name
}

export interface RawConfig {
  baseUrl?: unknown
  workspaceId?: unknown
  apiKey?: unknown
  displayName?: unknown
  defaultLabel?: unknown
  coldStartIfArchived?: unknown
  coldStartIfMissing?: unknown
  expectedRootStreamId?: unknown
  permissionRelay?: unknown
  pollMs?: unknown
  idleTimeoutMs?: unknown
  instanceId?: unknown
  runtimeSessionId?: unknown
  bikPath?: unknown
  keyScope?: unknown
  keyStore?: unknown
  keyDir?: unknown
  e2e?: unknown
  sealedFullTrace?: unknown
  traceMode?: unknown
  delegations?: unknown
}

export function parseConfigFile(text: string): RawConfig {
  const parsed = JSON.parse(text) as unknown
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("config file must be a JSON object")
  }
  return parsed as RawConfig
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

function parseColdStartIfArchived(value: unknown): "wait" | "replace" {
  return str(value)?.toLowerCase() === "wait" ? "wait" : "replace"
}

function parseColdStartIfMissing(value: unknown): "create" | "error" {
  return str(value)?.toLowerCase() === "error" ? "error" : "create"
}

function parseBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value
  const s = str(value)?.toLowerCase()
  if (s === undefined) return fallback
  if (["0", "false", "no", "off"].includes(s)) return false
  if (["1", "true", "yes", "on"].includes(s)) return true
  return fallback
}

function parseNum(value: unknown, fallback: number, min: number): number {
  const n = typeof value === "number" ? value : Number(str(value))
  return Number.isFinite(n) ? Math.max(min, Math.floor(n)) : fallback
}

function parseTraceMode(value: unknown): TraceMode | undefined {
  const mode = str(value)?.toLowerCase()
  return mode && TRACE_MODE_SET.has(mode) ? (mode as TraceMode) : undefined
}

const KEY_SCOPE_SET: ReadonlySet<string> = new Set(E2E_KEY_SCOPES)
const KEY_STORE_SET: ReadonlySet<string> = new Set(E2E_KEY_STORE_KINDS)

export interface LoadConfigInput {
  env: Record<string, string | undefined>
  cwd: string
  hostname: string
  file?: RawConfig
}

export type LoadConfigResult = { config: RemoteSessionConfig } | { error: string }

/** The key settings a session runs with; a supervisor that shares its config resolves the session's key with them. */
export function sessionKeySettings(config: RemoteSessionConfig, runtimeKind: string): RuntimeKeySettings {
  return {
    scope: config.keyScope,
    store: config.keyStore,
    dir: config.keyDir ?? join(homedir(), ".threa", "e2e-keys"),
    legacyPath: config.bikPath ?? join(homedir(), ".threa", `bik-${sanitizeId(runtimeKind)}.json`),
    instanceId: config.instanceId,
    identitySeed: config.apiKey,
  }
}

/** File values are the base and environment variables win. Pure: reads neither disk nor `process.env`. */
export function loadConfig(input: LoadConfigInput, identity: ConnectorIdentity): LoadConfigResult {
  const { env, cwd, hostname, file = {} } = input

  const baseUrl = str(env.THREA_BASE_URL) ?? str(file.baseUrl) ?? "https://app.threa.io"
  const workspaceId = str(env.THREA_WORKSPACE_ID) ?? str(file.workspaceId)
  const apiKey = str(env.THREA_API_KEY) ?? str(file.apiKey)

  const missing = [!workspaceId && "THREA_WORKSPACE_ID", !apiKey && "THREA_API_KEY"].filter(Boolean)
  if (missing.length > 0) {
    const hint = identity.configPathHint ? ` or ${identity.configPathHint}` : ""
    return { error: `Missing required config: ${missing.join(", ")}. Set env vars${hint}.` }
  }

  const displayName = defaultDisplayName(
    cwd,
    identity.displayNamePrefix,
    str(env.THREA_DISPLAY_NAME) ?? str(file.displayName)
  )
  const defaultLabel = str(env.THREA_DEFAULT_LABEL) ?? str(file.defaultLabel)
  const configuredTraceMode = str(env.THREA_TRACE_MODE) ?? file.traceMode
  const traceMode = configuredTraceMode === undefined ? "headline" : parseTraceMode(configuredTraceMode)
  if (!traceMode) {
    return { error: "Invalid traceMode: expected headline or commands." }
  }
  const seed = `${hostname}:${cwd}`
  const instanceId = sanitizeId(
    str(env.THREA_INSTANCE_ID) ?? str(file.instanceId) ?? deriveStableId(identity.idPrefix, seed)
  ).slice(0, 64)
  const runtimeSessionId = sanitizeId(
    str(env.THREA_RUNTIME_SESSION_ID) ?? str(file.runtimeSessionId) ?? deriveStableId(identity.sessionIdPrefix, seed)
  ).slice(0, 64)

  if (!instanceId || !runtimeSessionId) {
    return { error: "Could not derive a valid instanceId/runtimeSessionId (empty after sanitization)." }
  }

  const configuredKeyScope = str(env.THREA_E2E_KEY_SCOPE) ?? str(file.keyScope)
  if (configuredKeyScope !== undefined && !KEY_SCOPE_SET.has(configuredKeyScope.toLowerCase())) {
    return { error: `Invalid keyScope: expected one of ${E2E_KEY_SCOPES.join(", ")}.` }
  }
  const keyScope = (configuredKeyScope?.toLowerCase() as E2eKeyScope | undefined) ?? "host"

  const configuredKeyStore = str(env.THREA_E2E_KEY_STORE) ?? str(file.keyStore)
  if (configuredKeyStore !== undefined && !KEY_STORE_SET.has(configuredKeyStore.toLowerCase())) {
    return { error: `Invalid keyStore: expected one of ${E2E_KEY_STORE_KINDS.join(", ")}.` }
  }
  const keyStore = configuredKeyStore?.toLowerCase() as E2eKeyStoreKind | undefined

  return {
    config: {
      baseUrl: baseUrl.replace(/\/$/, ""),
      workspaceId: workspaceId!,
      apiKey: apiKey!,
      displayName,
      defaultLabel,
      coldStartIfArchived: parseColdStartIfArchived(str(env.THREA_COLD_START_IF_ARCHIVED) ?? file.coldStartIfArchived),
      coldStartIfMissing: parseColdStartIfMissing(str(env.THREA_COLD_START_IF_MISSING) ?? file.coldStartIfMissing),
      expectedRootStreamId: str(env.THREA_EXPECTED_ROOT_STREAM_ID) ?? str(file.expectedRootStreamId),
      instanceId,
      runtimeSessionId,
      permissionRelay: parseBool(env.THREA_PERMISSION_RELAY ?? file.permissionRelay, true),
      pollMs: parseNum(env.THREA_POLL_MS ?? file.pollMs, 3000, 1000),
      idleTimeoutMs: parseNum(env.THREA_IDLE_TIMEOUT_MS ?? file.idleTimeoutMs, 3_600_000, 60_000),
      bikPath: str(env.THREA_BIK_PATH) ?? str(file.bikPath),
      keyScope,
      keyStore,
      keyDir: str(env.THREA_E2E_KEY_DIR) ?? str(file.keyDir),
      e2e: parseBool(env.THREA_E2E ?? file.e2e, false),
      sealedFullTrace: parseBool(env.THREA_SEALED_FULL_TRACE ?? file.sealedFullTrace, true),
      traceMode,
      delegations: parseBool(env.THREA_DELEGATIONS ?? file.delegations, false),
    },
  }
}
