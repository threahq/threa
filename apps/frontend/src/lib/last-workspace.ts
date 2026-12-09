const STORAGE_PREFIX = "threa-last-workspace"

const LEGACY_KEY = STORAGE_PREFIX

function key(workosUserId: string): string {
  return `${STORAGE_PREFIX}:${workosUserId}`
}

export function getLastWorkspaceId(workosUserId: string): string | null {
  try {
    return localStorage.getItem(key(workosUserId))
  } catch {
    return null
  }
}

export function setLastWorkspaceId(workosUserId: string, workspaceId: string): void {
  try {
    localStorage.setItem(key(workosUserId), workspaceId)
    localStorage.removeItem(LEGACY_KEY)
  } catch {}
}

export function clearLastWorkspaceId(workosUserId: string): void {
  try {
    localStorage.removeItem(key(workosUserId))
  } catch {}
}

export function clearAllLastWorkspaceIds(): void {
  try {
    for (const storageKey of Object.keys(localStorage)) {
      if (storageKey === LEGACY_KEY || storageKey.startsWith(`${STORAGE_PREFIX}:`)) {
        localStorage.removeItem(storageKey)
      }
    }
  } catch {}
}

export function accountHomePath(workosUserId: string): string {
  const workspaceId = getLastWorkspaceId(workosUserId)
  return workspaceId ? `/w/${workspaceId}` : "/workspaces"
}
