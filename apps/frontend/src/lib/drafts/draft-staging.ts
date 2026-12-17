import type { JSONContent } from "@threahq/types"
import { accountStorageKey } from "@/lib/account-storage"
import { isEmptyContent } from "@/lib/prosemirror-utils"
import { getPerfCapture } from "@/lib/perf/capture"

const MAX_STAGED_CHARS = 256 * 1024

export interface StagedDraft {
  scope: string
  contentJson: JSONContent
  clientUpdatedAt: number
}

function workspacePrefix(workspaceId: string): string | null {
  return accountStorageKey(`draft-stage:${workspaceId}:`)
}

function keyFor(workspaceId: string, scope: string): string | null {
  return accountStorageKey(`draft-stage:${workspaceId}:${scope}`)
}

function storageAvailable(): boolean {
  return typeof localStorage !== "undefined"
}

function writeStage(key: string | null, contentJson: JSONContent): void {
  if (!storageAvailable() || key === null) return
  const capture = getPerfCapture()
  const stopStaging = capture.time("draft.staging")
  try {
    if (isEmptyContent(contentJson)) {
      localStorage.removeItem(key)
      return
    }
    const raw = JSON.stringify({ contentJson, clientUpdatedAt: Date.now() })
    if (raw.length > MAX_STAGED_CHARS) {
      localStorage.removeItem(key)
      return
    }
    localStorage.setItem(key, raw)
    capture.mark("draft.stagedChars", raw.length)
  } catch {
  } finally {
    stopStaging()
  }
}

function readStage(key: string | null): { contentJson: JSONContent; clientUpdatedAt: number } | null {
  if (!storageAvailable() || key === null) return null
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { contentJson?: unknown; clientUpdatedAt?: unknown }
    if (!parsed || typeof parsed !== "object" || !parsed.contentJson) return null
    return {
      contentJson: parsed.contentJson as JSONContent,
      clientUpdatedAt: typeof parsed.clientUpdatedAt === "number" ? parsed.clientUpdatedAt : Date.now(),
    }
  } catch {
    return null
  }
}

function removeStage(key: string | null): void {
  if (!storageAvailable() || key === null) return
  try {
    localStorage.removeItem(key)
  } catch {}
}

export function stageDraftContent(workspaceId: string, scope: string, contentJson: JSONContent): void {
  writeStage(keyFor(workspaceId, scope), contentJson)
}

export function readStagedDraft(workspaceId: string, scope: string): StagedDraft | null {
  const staged = readStage(keyFor(workspaceId, scope))
  return staged ? { scope, ...staged } : null
}

export function clearStagedDraft(workspaceId: string, scope: string): void {
  removeStage(keyFor(workspaceId, scope))
}

function editKeyFor(workspaceId: string, editKey: string): string | null {
  return accountStorageKey(`edit-stage:${workspaceId}:${editKey}`)
}

export function stageEditContent(workspaceId: string, editKey: string, contentJson: JSONContent): void {
  writeStage(editKeyFor(workspaceId, editKey), contentJson)
}

export function readStagedEdit(workspaceId: string, editKey: string): JSONContent | null {
  return readStage(editKeyFor(workspaceId, editKey))?.contentJson ?? null
}

export function clearStagedEdit(workspaceId: string, editKey: string): void {
  removeStage(editKeyFor(workspaceId, editKey))
}

export function listStagedDrafts(workspaceId: string): StagedDraft[] {
  if (!storageAvailable()) return []
  const prefix = workspacePrefix(workspaceId)
  if (prefix === null) return []
  const out: StagedDraft[] = []
  try {
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && key.startsWith(prefix)) keys.push(key)
    }
    for (const key of keys) {
      const entry = readStagedDraft(workspaceId, key.slice(prefix.length))
      if (entry) out.push(entry)
    }
  } catch {
    return out
  }
  return out
}
