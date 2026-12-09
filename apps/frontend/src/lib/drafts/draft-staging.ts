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

export function stageDraftContent(workspaceId: string, scope: string, contentJson: JSONContent): void {
  if (!storageAvailable()) return
  const key = keyFor(workspaceId, scope)
  if (key === null) return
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

export function readStagedDraft(workspaceId: string, scope: string): StagedDraft | null {
  if (!storageAvailable()) return null
  const key = keyFor(workspaceId, scope)
  if (key === null) return null
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { contentJson?: unknown; clientUpdatedAt?: unknown }
    if (!parsed || typeof parsed !== "object" || !parsed.contentJson) return null
    return {
      scope,
      contentJson: parsed.contentJson as JSONContent,
      clientUpdatedAt: typeof parsed.clientUpdatedAt === "number" ? parsed.clientUpdatedAt : Date.now(),
    }
  } catch {
    return null
  }
}

export function clearStagedDraft(workspaceId: string, scope: string): void {
  if (!storageAvailable()) return
  const key = keyFor(workspaceId, scope)
  if (key === null) return
  try {
    localStorage.removeItem(key)
  } catch {}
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
