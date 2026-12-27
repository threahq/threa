import { accountStorageKey } from "@/lib/account-storage"
import { workspaceScopedKey } from "@/lib/workspace-scoped-key"

const MAX_ENTRIES = 50

interface PlaceStoreOptions<T> {
  suffix: string
  ttlMs?: number
  parse: (entry: Record<string, unknown>) => T | null
}

type StoredPlaces = Record<string, Record<string, unknown>>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

function savedAt(entry: unknown): number {
  const at = isRecord(entry) ? entry.at : undefined
  return typeof at === "number" && Number.isFinite(at) ? at : 0
}

export function createPlaceStore<T extends object>({ suffix, ttlMs = Infinity, parse }: PlaceStoreOptions<T>) {
  const readAll = (): StoredPlaces => {
    const key = accountStorageKey(suffix)
    if (typeof localStorage === "undefined" || key === null) return {}
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "{}")
      return isRecord(stored) ? (stored as StoredPlaces) : {}
    } catch {
      return {}
    }
  }
  const writeAll = (places: StoredPlaces) => {
    const key = accountStorageKey(suffix)
    if (typeof localStorage === "undefined" || key === null) return
    try {
      localStorage.setItem(key, JSON.stringify(places))
    } catch {}
  }
  return {
    save(workspaceId: string, id: string, place: T): void {
      const places = readAll()
      places[workspaceScopedKey(workspaceId, id)] = { ...place, at: Date.now() }
      const oldestFirst = Object.keys(places).sort((a, b) => savedAt(places[a]) - savedAt(places[b]))
      for (const key of oldestFirst.slice(0, Math.max(0, oldestFirst.length - MAX_ENTRIES))) delete places[key]
      writeAll(places)
    },
    load(workspaceId: string, id: string): T | null {
      const entry = readAll()[workspaceScopedKey(workspaceId, id)]
      if (!isRecord(entry) || Date.now() - savedAt(entry) > ttlMs) return null
      return parse(entry)
    },
    clear(workspaceId: string, id: string): void {
      const places = readAll()
      const key = workspaceScopedKey(workspaceId, id)
      if (!(key in places)) return
      delete places[key]
      writeAll(places)
    },
  }
}
