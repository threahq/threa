import { accountStorageKey } from "@/lib/account-storage"

export type NewMessageType = "message" | "topic"

const MRU_CAP = 5
const PRE_RENAME_KEY_PREFIX = "board"
const mruStorageKey = (workspaceId: string) =>
  accountStorageKey(`${PRE_RENAME_KEY_PREFIX}:post-target-mru:${workspaceId}`)
const draftTargetKey = (workspaceId: string) =>
  accountStorageKey(`${PRE_RENAME_KEY_PREFIX}:new-post:target:${workspaceId}`)
const draftTypeKey = (workspaceId: string) => accountStorageKey(`${PRE_RENAME_KEY_PREFIX}:new-post:type:${workspaceId}`)

const draftListeners = new Set<() => void>()

export function subscribeDraftSettings(listener: () => void): () => void {
  draftListeners.add(listener)
  return () => draftListeners.delete(listener)
}

function readKey(key: string | null): string {
  if (key === null) return ""
  try {
    return localStorage.getItem(key) ?? ""
  } catch {
    return ""
  }
}

function writeKey(key: string | null, value: string): void {
  if (key === null) return
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {}
  for (const listener of draftListeners) listener()
}

export function readDraftTarget(workspaceId: string): string {
  return readKey(draftTargetKey(workspaceId))
}

export function writeDraftTarget(workspaceId: string, value: string): void {
  writeKey(draftTargetKey(workspaceId), value)
}

const TYPE_OF_DRAFTS_SAVED_BEFORE_TYPES: NewMessageType = "topic"

export function readDraftType(workspaceId: string): NewMessageType {
  return readKey(draftTypeKey(workspaceId)) === "message" ? "message" : TYPE_OF_DRAFTS_SAVED_BEFORE_TYPES
}

export function writeDraftType(workspaceId: string, type: NewMessageType | null): void {
  writeKey(draftTypeKey(workspaceId), type ?? "")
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
