import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { inventoryPath } from "./inventory"

export function resumeActiveLockPath(): string {
  return join(dirname(inventoryPath()), "resume-active.lock")
}

export const RECONCILE_LOCK_WAIT_MS = 30_000

export interface LockOptions {
  pid?: number
  isAlive?: (pid: number) => boolean
  sleep?: (ms: number) => Promise<void>
  timeoutMs?: number
  pollMs?: number
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

function stealStaleLock(path: string, holder: number, pid: number, isAlive: (pid: number) => boolean): boolean {
  const markerPath = `${path}.steal`
  try {
    writeFileSync(markerPath, String(pid), { flag: "wx" })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    try {
      const owner = Number(readFileSync(markerPath, "utf8")) || undefined
      if (owner !== undefined && owner !== pid && !isAlive(owner)) unlinkSync(markerPath)
    } catch {}
    return false
  }
  try {
    if (Number(readFileSync(path, "utf8")) !== holder || isAlive(holder)) return false
    unlinkSync(path)
    return true
  } catch {
    return false
  } finally {
    try {
      unlinkSync(markerPath)
    } catch {}
  }
}

export async function acquireProcessLock(path: string, options: LockOptions = {}): Promise<() => void> {
  const pid = options.pid ?? process.pid
  const isAlive = options.isAlive ?? processAlive
  const sleep = options.sleep ?? Bun.sleep
  const timeoutMs = options.timeoutMs ?? 10 * 60_000
  const pollMs = options.pollMs ?? 250
  mkdirSync(dirname(path), { recursive: true })
  const deadline = Date.now() + timeoutMs
  while (true) {
    try {
      writeFileSync(path, String(pid), { flag: "wx" })
      return () => {
        try {
          if (readFileSync(path, "utf8") === String(pid)) unlinkSync(path)
        } catch {}
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
    let holder: number | undefined
    try {
      holder = Number(readFileSync(path, "utf8")) || undefined
    } catch {
      continue
    }
    if (holder !== undefined && holder !== pid && !isAlive(holder)) {
      if (stealStaleLock(path, holder, pid, isAlive)) continue
    }
    if (Date.now() >= deadline) {
      let current: number | undefined
      try {
        current = Number(readFileSync(path, "utf8")) || undefined
      } catch {
        current = holder
      }
      throw new Error(
        `lock ${path} held by pid ${current ?? holder ?? "unknown"} for over ${Math.round(timeoutMs / 1000)}s; ` +
          "another revival pass appears stuck"
      )
    }
    await sleep(pollMs)
  }
}
