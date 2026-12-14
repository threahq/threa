import { useSyncExternalStore } from "react"

let flashConversationId: string | null = null
let onPostedRef: ((conversationId?: string) => void) | undefined
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function setBoardFlash(conversationId: string | null): void {
  if (flashConversationId === conversationId) return
  flashConversationId = conversationId
  emit()
}

export function registerComposeOnPosted(onPosted: (conversationId?: string) => void): () => void {
  onPostedRef = onPosted
  return () => {
    if (onPostedRef === onPosted) onPostedRef = undefined
  }
}

export function notifyComposePosted(conversationId?: string): void {
  onPostedRef?.(conversationId)
}

export function resetBoardFlashStoreCache(): void {
  onPostedRef = undefined
  if (flashConversationId === null) return
  flashConversationId = null
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useBoardFlash(conversationId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => flashConversationId === conversationId,
    () => false
  )
}
