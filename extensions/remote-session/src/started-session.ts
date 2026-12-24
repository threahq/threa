import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { ThreaApiError, ThreaClient, type RuntimeSessionLink, type ThreaClientOptions } from "./client"
import { readJsonFile, writeFileAtomic } from "./config-file"
import { sanitizeId, str, type RemoteSessionConfig } from "./identity"

/** A session Threa linked for a scratchpad, as the machine that starts it records it. */
export interface StartedSessionRecord {
  instanceId: string
  runtimeSessionId: string
  rootStreamId: string
  /** When the session was started, so a restarted starter still knows how long it has been coming up. */
  startedAt: string
}

export const SESSION_RECORD_FILE = "session.json"

function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 64 && sanitizeId(value) === value
}

/** The id names a directory (and a unit instance, where sessions run as units), so anything outside the id alphabet is refused. */
export function startedSessionDir(sessionsDir: string, runtimeSessionId: string): string {
  if (!isId(runtimeSessionId)) throw new Error(`Invalid session id ${JSON.stringify(runtimeSessionId)}`)
  return join(sessionsDir, runtimeSessionId)
}

export function writeStartedSession(sessionsDir: string, record: StartedSessionRecord): void {
  if (!isId(record.instanceId)) throw new Error(`Invalid instance id ${JSON.stringify(record.instanceId)}`)
  const path = join(startedSessionDir(sessionsDir, record.runtimeSessionId), SESSION_RECORD_FILE)
  writeFileAtomic(path, `${JSON.stringify(record)}\n`)
}

/** Absent is undefined; a damaged record throws. `raw` carries whatever else the writer recorded, unchecked. */
export function readStartedSession(
  sessionsDir: string,
  runtimeSessionId: string
): { record: StartedSessionRecord; raw: Record<string, unknown> } | undefined {
  const path = join(startedSessionDir(sessionsDir, runtimeSessionId), SESSION_RECORD_FILE)
  const raw = readJsonFile(path)
  if (!raw) return undefined
  const rootStreamId = str(raw.rootStreamId)
  const startedAt = str(raw.startedAt)
  if (
    !isId(raw.instanceId) ||
    raw.runtimeSessionId !== runtimeSessionId ||
    !rootStreamId ||
    !startedAt ||
    Number.isNaN(Date.parse(startedAt))
  ) {
    throw new Error(
      `Could not read ${path}: expected instanceId, runtimeSessionId ${runtimeSessionId}, rootStreamId and startedAt`
    )
  }
  return { record: { instanceId: raw.instanceId, runtimeSessionId, rootStreamId, startedAt }, raw }
}

/** Every recorded session; a damaged one is logged and left out, so it cannot hold the others back. */
export function listStartedSessions(sessionsDir: string, log: (message: string) => void): StartedSessionRecord[] {
  if (!existsSync(sessionsDir)) return []
  return readdirSync(sessionsDir).flatMap((name) => {
    try {
      const found = readStartedSession(sessionsDir, name)
      return found ? [found.record] : []
    } catch (error) {
      log(`skipping session ${name}: ${error instanceof Error ? error.message : String(error)}`)
      return []
    }
  })
}

/** What makes a session config resume the recorded link and nothing else: it never creates or replaces a scratchpad. */
export function startedSessionLink(record: StartedSessionRecord) {
  return {
    instanceId: record.instanceId,
    runtimeSessionId: record.runtimeSessionId,
    expectedRootStreamId: record.rootStreamId,
    coldStartIfArchived: "wait",
    coldStartIfMissing: "error",
    delegations: false,
    e2e: false,
  } satisfies Partial<RemoteSessionConfig>
}

/** Reports when Threa no longer has the session's link, which ends a started session for good. */
export class StartedSessionClient extends ThreaClient {
  constructor(
    options: ThreaClientOptions,
    private readonly onLinkGone: () => void
  ) {
    super(options)
  }

  override async createSession(body: Record<string, unknown>): Promise<RuntimeSessionLink> {
    try {
      return await super.createSession(body)
    } catch (error) {
      if (error instanceof ThreaApiError && error.status === 409 && error.code === "RUNTIME_SESSION_NOT_FOUND") {
        this.onLinkGone()
      }
      throw error
    }
  }
}
