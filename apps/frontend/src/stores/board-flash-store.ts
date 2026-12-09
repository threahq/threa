import { useSyncExternalStore } from "react"

let flashConversationId: string | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function setBoardFlash(conversationId: string | null): void {
  if (flashConversationId === conversationId) return
  flashConversationId = conversationId
  emit()
}

export function resetBoardFlashStoreCache(): void {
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
