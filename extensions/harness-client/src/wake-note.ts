import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { isSafeSessionFileName } from "./harness-links"

/** Left by harnessd when it wakes a session it suspended for idling, for the revived session to read at boot. */
export interface SessionWakeNote {
  runtimeSessionId: string
  /** ISO instant harnessd wound the session down. */
  suspendedAt: string
  /** ISO instant the queued turn arrived and harnessd started the revival. */
  wokeAt: string
}

/** An older note belonged to a failed revival and is ignored. */
export const WAKE_NOTE_TTL_MS = 60 * 60_000

export function wakeNotesDir(): string {
  return process.env.THREA_HARNESS_WAKE_NOTES_DIR || join(homedir(), ".threa", "harnessd", "wake")
}

function notePath(runtimeSessionId: string): string | undefined {
  if (!isSafeSessionFileName(runtimeSessionId)) return undefined
  return join(wakeNotesDir(), `${runtimeSessionId}.json`)
}

/** Best-effort: a wake must never fail because its note could not be written. */
export function writeSessionWakeNote(note: SessionWakeNote): void {
  const path = notePath(note.runtimeSessionId)
  if (!path) return
  try {
    mkdirSync(wakeNotesDir(), { recursive: true })
    writeFileSync(path, `${JSON.stringify(note, null, 2)}\n`)
  } catch {}
}

/** Reads and removes the note if still fresh, so a second reader finds nothing. Never throws. */
export function takeSessionWakeNote(runtimeSessionId: string, nowMs = Date.now()): SessionWakeNote | undefined {
  let parsed: Partial<SessionWakeNote>
  try {
    const path = notePath(runtimeSessionId)
    if (!path || !existsSync(path)) return undefined
    const raw = readFileSync(path, "utf8")
    rmSync(path, { force: true })
    parsed = JSON.parse(raw) as Partial<SessionWakeNote>
  } catch {
    return undefined
  }
  if (
    typeof parsed.suspendedAt !== "string" ||
    typeof parsed.wokeAt !== "string" ||
    !parsed.suspendedAt ||
    !parsed.wokeAt
  ) {
    return undefined
  }
  const wokeAtMs = Date.parse(parsed.wokeAt)
  if (!Number.isFinite(wokeAtMs) || nowMs - wokeAtMs > WAKE_NOTE_TTL_MS) return undefined
  return { runtimeSessionId, suspendedAt: parsed.suspendedAt, wokeAt: parsed.wokeAt }
}
