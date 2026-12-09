import { accountStorageKey } from "@/lib/account-storage"
import { workspaceScopedKey } from "@/lib/workspace-scoped-key"

const STORAGE_SUFFIX = "timeline-anchors"
const ANCHOR_TTL_MS = 12 * 60 * 60 * 1000
const MAX_ENTRIES = 50

export interface TimelineAnchor {
  targetId: string
  offsetPx: number
}

interface StoredAnchor extends TimelineAnchor {
  at: number
}

function readAll(): Record<string, StoredAnchor> {
  if (typeof localStorage === "undefined") return {}
  const key = accountStorageKey(STORAGE_SUFFIX)
  if (key === null) return {}
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {}
    return parsed as Record<string, StoredAnchor>
  } catch {
    return {}
  }
}

function writeAll(map: Record<string, StoredAnchor>): void {
  if (typeof localStorage === "undefined") return
  const key = accountStorageKey(STORAGE_SUFFIX)
  if (key === null) return
  try {
    localStorage.setItem(key, JSON.stringify(map))
  } catch {}
}

export function saveTimelineAnchor(workspaceId: string, streamId: string, anchor: TimelineAnchor): void {
  const map = readAll()
  map[workspaceScopedKey(workspaceId, streamId)] = { ...anchor, at: Date.now() }
  const ids = Object.keys(map)
  if (ids.length > MAX_ENTRIES) {
    const atOf = (id: string) => {
      const at = map[id]?.at
      return typeof at === "number" && Number.isFinite(at) ? at : 0
    }
    ids.sort((a, b) => atOf(a) - atOf(b))
    for (const id of ids.slice(0, ids.length - MAX_ENTRIES)) delete map[id]
  }
  writeAll(map)
}

export function loadTimelineAnchor(workspaceId: string, streamId: string): TimelineAnchor | null {
  const entry = readAll()[workspaceScopedKey(workspaceId, streamId)]
  if (!entry) return null
  if (typeof entry.targetId !== "string" || !Number.isFinite(entry.offsetPx) || !Number.isFinite(entry.at)) return null
  if (Date.now() - entry.at > ANCHOR_TTL_MS) return null
  return { targetId: entry.targetId, offsetPx: entry.offsetPx }
}

export function clearTimelineAnchor(workspaceId: string, streamId: string): void {
  const key = workspaceScopedKey(workspaceId, streamId)
  const map = readAll()
  if (!(key in map)) return
  delete map[key]
  writeAll(map)
}
