import { workspaceScopedKey } from "@/lib/workspace-scoped-key"

const HANDOFF_TTL_MS = 30 * 1000

const cache = new Map<string, number>()
const listeners = new Map<string, Set<() => void>>()

export function requestConversationReplyOpen(workspaceId: string, conversationId: string): void {
  const key = workspaceScopedKey(workspaceId, conversationId)
  cache.set(key, Date.now() + HANDOFF_TTL_MS)
  const subs = listeners.get(key)
  if (subs) {
    for (const listener of subs) listener()
  }
}

export function consumeConversationReplyOpen(workspaceId: string, conversationId: string): boolean {
  const key = workspaceScopedKey(workspaceId, conversationId)
  const expiresAt = cache.get(key)
  if (expiresAt === undefined) return false
  cache.delete(key)
  return expiresAt >= Date.now()
}

export function subscribeConversationReplyOpen(
  workspaceId: string,
  conversationId: string,
  listener: () => void
): () => void {
  const key = workspaceScopedKey(workspaceId, conversationId)
  let subs = listeners.get(key)
  if (!subs) {
    subs = new Set()
    listeners.set(key, subs)
  }
  subs.add(listener)
  return () => {
    const set = listeners.get(key)
    if (!set) return
    set.delete(listener)
    if (set.size === 0) listeners.delete(key)
  }
}

export function resetConversationReplyOpenStoreCache(): void {
  cache.clear()
  listeners.clear()
}
