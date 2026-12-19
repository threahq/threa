const STORAGE_PREFIX = "threa-ws-config"
const listeners = new Set<() => void>()

export function subscribeToCachedWsConfig(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export interface CachedWsConfig {
  region: string
  wsUrl: string
}

function key(workspaceId: string): string {
  return `${STORAGE_PREFIX}:${workspaceId}`
}

export function getCachedWsConfig(workspaceId: string): CachedWsConfig | null {
  try {
    const raw = localStorage.getItem(key(workspaceId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedWsConfig>
    if (typeof parsed?.region !== "string" || typeof parsed?.wsUrl !== "string") return null
    return { region: parsed.region, wsUrl: parsed.wsUrl }
  } catch {
    return null
  }
}

export function setCachedWsConfig(workspaceId: string, config: CachedWsConfig): void {
  try {
    localStorage.setItem(key(workspaceId), JSON.stringify(config))
  } catch {
    return
  }
  for (const listener of listeners) listener()
}
