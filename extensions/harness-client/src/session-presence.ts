import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { isSafeSessionFileName } from "./harness-links"

/** What the live session last published, for harnessd to re-post while it is suspended. Never carries status or the BIK. */
export interface SessionPresenceSnapshot {
  runtimeKind: string
  instanceId: string
  runtimeSessionId: string
  displayName?: string
  /** `capabilities` exactly as the session last published them. */
  capabilities: Record<string, unknown>
  /** `manifest` exactly as the session last published it. */
  manifest?: Record<string, unknown>
  updatedAt: string
}

/** Marks presence a supervisor posted on a session's behalf; the server drops it once the supervisor stops re-posting. */
export const SUPERVISOR_HELD_CAPABILITY = "supervisorHeld"

/** Marks supervisor-held presence that starts the sessions Threa links for it, listed by `bot-runtime/sessions/startable`. */
export const SESSION_STARTER_CAPABILITY = "sessionStarter"

/**
 * Presence for a suspended session: available and advertising what it last advertised, with no status text and no BIK.
 * The `supervisorHeld` marker keeps the server from clearing the session's registered key on this keyless write.
 */
export function heldPresenceBody(snapshot: Omit<SessionPresenceSnapshot, "updatedAt">): Record<string, unknown> {
  return {
    runtimeKind: snapshot.runtimeKind,
    instanceId: snapshot.instanceId,
    runtimeSessionId: snapshot.runtimeSessionId,
    ...(snapshot.displayName ? { displayName: snapshot.displayName } : {}),
    status: "available",
    acceptingInvocations: true,
    capabilities: { ...snapshot.capabilities, [SUPERVISOR_HELD_CAPABILITY]: true },
    ...(snapshot.manifest ? { manifest: snapshot.manifest } : {}),
  }
}

export function sessionPresenceDir(): string {
  return process.env.THREA_HARNESS_PRESENCE_DIR || join(homedir(), ".threa", "harnessd", "presence")
}

function presencePath(runtimeSessionId: string): string | undefined {
  if (!isSafeSessionFileName(runtimeSessionId)) return undefined
  return join(sessionPresenceDir(), `${runtimeSessionId}.json`)
}

/** Best-effort: a session must never fail a presence write because the snapshot could not be stored. */
export function writeSessionPresence(snapshot: Omit<SessionPresenceSnapshot, "updatedAt">): void {
  const path = presencePath(snapshot.runtimeSessionId)
  if (!path) return
  try {
    mkdirSync(sessionPresenceDir(), { recursive: true })
    const record: SessionPresenceSnapshot = { ...snapshot, updatedAt: new Date().toISOString() }
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`)
  } catch {}
}

/** Undefined when the snapshot is missing, unreadable or malformed. */
export function readSessionPresence(runtimeSessionId: string): SessionPresenceSnapshot | undefined {
  let parsed: Partial<SessionPresenceSnapshot>
  try {
    const path = presencePath(runtimeSessionId)
    if (!path || !existsSync(path)) return undefined
    parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<SessionPresenceSnapshot>
  } catch {
    return undefined
  }
  if (
    typeof parsed.runtimeKind !== "string" ||
    typeof parsed.instanceId !== "string" ||
    !parsed.runtimeKind ||
    !parsed.instanceId ||
    typeof parsed.capabilities !== "object" ||
    parsed.capabilities === null ||
    Array.isArray(parsed.capabilities)
  ) {
    return undefined
  }
  return {
    runtimeKind: parsed.runtimeKind,
    instanceId: parsed.instanceId,
    runtimeSessionId,
    ...(typeof parsed.displayName === "string" && parsed.displayName ? { displayName: parsed.displayName } : {}),
    capabilities: parsed.capabilities as Record<string, unknown>,
    ...(typeof parsed.manifest === "object" && parsed.manifest !== null && !Array.isArray(parsed.manifest)
      ? { manifest: parsed.manifest as Record<string, unknown> }
      : {}),
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
  }
}

/** For a session that published itself offline, so harnessd stops speaking for it. */
export function clearSessionPresence(runtimeSessionId: string): void {
  const path = presencePath(runtimeSessionId)
  if (!path) return
  try {
    rmSync(path, { force: true })
  } catch {}
}
