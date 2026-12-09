import { accountStorageKey } from "@/lib/account-storage"

const MRU_CAP = 5
const mruStorageKey = (workspaceId: string) => accountStorageKey(`board:post-target-mru:${workspaceId}`)
const draftTargetKey = (workspaceId: string) => accountStorageKey(`board:new-post:target:${workspaceId}`)

export function readDraftTarget(workspaceId: string): string {
  const key = draftTargetKey(workspaceId)
  if (key === null) return ""
  try {
    return localStorage.getItem(key) ?? ""
  } catch {
    return ""
  }
}

export function writeDraftTarget(workspaceId: string, value: string): void {
  const key = draftTargetKey(workspaceId)
  if (key === null) return
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {}
}

export function readTargetMru(workspaceId: string): string[] {
  const key = mruStorageKey(workspaceId)
  if (key === null) return []
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((v): v is string => typeof v === "string").slice(0, MRU_CAP)
  } catch {
    return []
  }
}

export function pushTargetMru(workspaceId: string, value: string): void {
  if (!value) return
  const key = mruStorageKey(workspaceId)
  if (key === null) return
  try {
    const next = [value, ...readTargetMru(workspaceId).filter((v) => v !== value)].slice(0, MRU_CAP)
    localStorage.setItem(key, JSON.stringify(next))
  } catch {}
}
