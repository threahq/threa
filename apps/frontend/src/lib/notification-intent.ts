let pending: { workspaceId: string; workosUserId: string } | null = null
const listeners = new Set<() => void>()

export function setNotificationIntent(workspaceId: string, workosUserId: string): void {
  pending = { workspaceId, workosUserId }
  for (const listener of [...listeners]) listener()
}

export function subscribeNotificationIntent(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function takeNotificationIntent(workspaceId: string): string | null {
  if (pending?.workspaceId !== workspaceId) return null
  const id = pending.workosUserId
  pending = null
  return id
}
