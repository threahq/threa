import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

/** What a live harness runtime is linked to, one file per runtime session. */

export interface HarnessLink {
  runtimeKind: string
  runtimeSessionId: string
  instanceId: string
  rootStreamId: string
  /** The runtime's working directory — the worktree a reaper would clean up. */
  worktree: string
  /** Owning process, so a reader can tell a live runtime from an abandoned record. */
  pid: number
  updatedAt: string
  /**
   * Set when the restore grace expired: harnessd may preserve and remove the worktree on its next pass with no further
   * margin. {@link recordHarnessLink} never writes it, so a relink clears it.
   */
  windDownRequestedAt?: string
}

export function harnessLinksDir(): string {
  return process.env.THREA_HARNESS_LINKS_DIR || join(homedir(), ".threa", "harnessd", "links")
}

/** Whether the id is already a safe single path segment; ids are refused rather than sanitised, so two never share a file. */
export function isSafeSessionFileName(runtimeSessionId: string): boolean {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(runtimeSessionId)) return false
  return runtimeSessionId !== "." && runtimeSessionId !== ".."
}

function linkPath(runtimeSessionId: string): string | undefined {
  if (!isSafeSessionFileName(runtimeSessionId)) return undefined
  return join(harnessLinksDir(), `${runtimeSessionId}.json`)
}

/** Best-effort, never throws. Supersedes any other record for the same worktree. */
export function recordHarnessLink(
  link: Omit<HarnessLink, "updatedAt" | "pid" | "windDownRequestedAt"> & { pid?: number }
): void {
  const path = linkPath(link.runtimeSessionId)
  if (!path) return
  try {
    mkdirSync(harnessLinksDir(), { recursive: true })
    const record: HarnessLink = {
      ...link,
      pid: link.pid ?? process.pid,
      updatedAt: new Date().toISOString(),
    }
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`)
    for (const other of readHarnessLinks()) {
      if (other.worktree === record.worktree && other.runtimeSessionId !== record.runtimeSessionId) {
        clearHarnessLink(other.runtimeSessionId)
      }
    }
  } catch {}
}

/** Hands the worktree to harnessd to preserve and remove once the restore grace expired. No-op when nothing was recorded. */
export function markHarnessLinkWoundDown(runtimeSessionId: string): void {
  const path = linkPath(runtimeSessionId)
  if (!path) return
  try {
    const existing = readHarnessLinks().find((link) => link.runtimeSessionId === runtimeSessionId)
    if (!existing) return
    const record: HarnessLink = { ...existing, windDownRequestedAt: new Date().toISOString() }
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`)
  } catch {}
}

/** Only for a completed wind-down or a stale record; never on ordinary shutdown, or the reaper finds nothing to reap. */
export function clearHarnessLink(runtimeSessionId: string): void {
  const path = linkPath(runtimeSessionId)
  if (!path) return
  try {
    rmSync(path, { force: true })
  } catch {}
}

/** Every recorded link. Unreadable or malformed files are skipped, not fatal. */
export function readHarnessLinks(): HarnessLink[] {
  const dir = harnessLinksDir()
  if (!existsSync(dir)) return []
  const links: HarnessLink[] = []
  let entries: string[]
  try {
    entries = readdirSync(dir).filter((name) => name.endsWith(".json"))
  } catch (error) {
    throw new Error(`harnessd: could not read the harness link directory ${dir}: ${error}`)
  }
  for (const entry of entries) {
    try {
      const parsed = JSON.parse(readFileSync(join(dir, entry), "utf8")) as Partial<HarnessLink>
      if (
        typeof parsed.runtimeSessionId === "string" &&
        typeof parsed.rootStreamId === "string" &&
        typeof parsed.worktree === "string" &&
        parsed.runtimeSessionId &&
        parsed.rootStreamId &&
        parsed.worktree
      ) {
        links.push({
          runtimeKind: typeof parsed.runtimeKind === "string" ? parsed.runtimeKind : "unknown",
          runtimeSessionId: parsed.runtimeSessionId,
          instanceId: typeof parsed.instanceId === "string" ? parsed.instanceId : "",
          rootStreamId: parsed.rootStreamId,
          worktree: parsed.worktree,
          pid: typeof parsed.pid === "number" ? parsed.pid : 0,
          updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
          ...(typeof parsed.windDownRequestedAt === "string" && parsed.windDownRequestedAt
            ? { windDownRequestedAt: parsed.windDownRequestedAt }
            : {}),
        })
      }
    } catch {}
  }
  return links
}
