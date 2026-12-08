import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { assertSafeBaseUrl } from "../config"
import { UsageError } from "../output"

/** The JSON shape of the config file, and what every memory command is bound to. */
export interface MemoryConfig {
  baseUrl: string
  apiKey: string
  workspaceId: string
}

const SETTINGS = [
  { key: "baseUrl", env: "MEMORY_BASE_URL" },
  { key: "apiKey", env: "MEMORY_API_KEY" },
  { key: "workspaceId", env: "MEMORY_WORKSPACE_ID" },
] as const

const CONFIG_HINT =
  "Set MEMORY_BASE_URL, MEMORY_API_KEY and MEMORY_WORKSPACE_ID, or write { baseUrl, apiKey, workspaceId } " +
  "to ~/.threa/memory.json (mode 0600) or to the file named by MEMORY_CONFIG. Environment variables win over the file."

function configError(message: string): UsageError {
  return new UsageError(`[memory] ${message}`, { code: "CONFIG", hint: CONFIG_HINT })
}

/** The file named by MEMORY_CONFIG, else `~/.threa/memory.json`. */
export function memoryConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  // env.HOME first: Bun's homedir() ignores a runtime HOME override.
  return env.MEMORY_CONFIG || join(env.HOME ?? homedir(), ".threa", "memory.json")
}

/**
 * Writes the config file, replacing any existing one: a new directory 0700, the file 0600, through a temp file and a
 * rename so a reader never sees a partial file. Returns the path written.
 */
export function writeMemoryConfig(config: MemoryConfig, env: NodeJS.ProcessEnv = process.env): string {
  const path = memoryConfigPath(env)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600, flag: "wx" })
  try {
    renameSync(tmp, path)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
  return path
}

/** Reads the config file and its mode; a missing default file is empty, a missing MEMORY_CONFIG file is refused. */
function readMemoryConfigFile(path: string, explicit: boolean): { values: Partial<MemoryConfig>; mode: number } {
  let mode: number
  try {
    mode = statSync(path).mode
  } catch (error) {
    if (explicit) throw configError(`MEMORY_CONFIG points to ${path}, but it could not be read.`)
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT") return { values: {}, mode: 0 }
    throw configError(`Config file ${path} exists but could not be read (${code}). Check its permissions.`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"))
  } catch {
    throw configError(`Config file ${path} is not readable JSON.`)
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw configError(`Config file ${path} must contain a JSON object with { baseUrl, apiKey, workspaceId }.`)
  }
  const file = parsed as Record<string, unknown>
  const config: Partial<MemoryConfig> = {}
  for (const { key } of SETTINGS) {
    const value = file[key]
    if (value === undefined) continue
    if (typeof value !== "string") throw configError(`Config file ${path}: "${key}" must be a string.`)
    config[key] = value
  }
  return { values: config, mode }
}

/** The complete config the file holds, or null when it is missing, unreadable or incomplete. */
export function readSavedMemoryConfig(env: NodeJS.ProcessEnv = process.env): MemoryConfig | null {
  try {
    const { values } = readMemoryConfigFile(memoryConfigPath(env), false)
    return values.baseUrl && values.apiKey && values.workspaceId ? (values as MemoryConfig) : null
  } catch {
    return null
  }
}

/** The environment variables set in `env` that win over the config file. */
export function memoryEnvOverrides(env: NodeJS.ProcessEnv): string[] {
  return SETTINGS.filter(({ env: name }) => env[name]).map(({ env: name }) => name)
}

/**
 * Each setting from its environment variable, else from the config file, which is read only when env leaves a setting
 * out and must then be private to its owner. Throws a UsageError (exit 2) naming what is missing or unsafe.
 */
export function loadMemoryConfig(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): MemoryConfig {
  const path = memoryConfigPath(env)
  const fromFile = SETTINGS.some(({ env: name }) => !env[name])
    ? readMemoryConfigFile(path, Boolean(env.MEMORY_CONFIG))
    : null
  const resolved: Partial<MemoryConfig> = {}
  const missing: string[] = []
  for (const { key, env: name } of SETTINGS) {
    const value = env[name] || fromFile?.values[key]
    if (value) resolved[key] = value
    else missing.push(name)
  }
  if (missing.length > 0) throw configError(`Missing required config: ${missing.join(", ")}.`)
  // Windows reports every file as 0o666 and chmod cannot narrow it.
  if (fromFile && platform !== "win32" && (fromFile.mode & 0o077) !== 0) {
    throw configError(
      `Config file ${path} holds an API key and is readable by other users (mode ${(fromFile.mode & 0o777).toString(8)}). ` +
        `Run: chmod 600 ${path}`
    )
  }
  const config = resolved as MemoryConfig
  try {
    assertSafeBaseUrl(config.baseUrl, "[memory] MEMORY_BASE_URL")
  } catch (error) {
    throw new UsageError((error as Error).message, { code: "CONFIG", hint: CONFIG_HINT })
  }
  return config
}
