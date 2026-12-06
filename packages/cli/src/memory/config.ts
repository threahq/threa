import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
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

/** Reads the config file; a missing default file is empty, a missing MEMORY_CONFIG file or a readable-by-others one is refused. */
function readMemoryConfigFile(path: string, explicit: boolean, platform: NodeJS.Platform): Partial<MemoryConfig> {
  let mode: number
  try {
    mode = statSync(path).mode
  } catch {
    if (explicit) throw configError(`MEMORY_CONFIG points to ${path}, but it could not be read.`)
    return {}
  }
  // Windows reports every file as 0o666 and chmod cannot narrow it.
  if (platform !== "win32" && (mode & 0o077) !== 0) {
    throw configError(
      `Config file ${path} holds an API key and is readable by other users (mode ${(mode & 0o777).toString(8)}). ` +
        `Run: chmod 600 ${path}`
    )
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
  return config
}

/** Each setting from its environment variable, else from the config file. Throws a UsageError (exit 2) naming what is missing or unsafe. */
export function loadMemoryConfig(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): MemoryConfig {
  const file = readMemoryConfigFile(memoryConfigPath(env), Boolean(env.MEMORY_CONFIG), platform)
  const resolved: Partial<MemoryConfig> = {}
  const missing: string[] = []
  for (const { key, env: name } of SETTINGS) {
    const value = env[name] || file[key]
    if (value) resolved[key] = value
    else missing.push(name)
  }
  if (missing.length > 0) throw configError(`Missing required config: ${missing.join(", ")}.`)
  const config = resolved as MemoryConfig
  try {
    assertSafeBaseUrl(config.baseUrl, "[memory] MEMORY_BASE_URL")
  } catch (error) {
    throw new UsageError((error as Error).message, { code: "CONFIG", hint: CONFIG_HINT })
  }
  return config
}
