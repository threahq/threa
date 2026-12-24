import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { parseConfigFile, type RawConfig } from "./identity"

/** A missing file returns undefined; a damaged one is logged and ignored so env vars can still carry the config. */
export function readConfigFile(path: string, log: (message: string) => void): RawConfig | undefined {
  if (!existsSync(path)) return undefined
  try {
    return parseConfigFile(readFileSync(path, "utf8"))
  } catch (error) {
    log(`ignoring ${path}: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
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

/** Owner-only from the first byte and swapped in whole: an existing looser mode never applies, and no reader or crash sees a half-written file. */
export function writeFileAtomic(path: string, content: string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, content, { mode, flag: "wx" })
  chmodSync(temp, mode)
  renameSync(temp, path)
}
