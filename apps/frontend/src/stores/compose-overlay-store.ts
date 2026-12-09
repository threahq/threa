import { useSyncExternalStore } from "react"

interface ComposeOverlayState {
  open: boolean
  defaultTarget?: string
}

let state: ComposeOverlayState = { open: false }
const listeners = new Set<() => void>()

let onPostedRef: ((conversationId?: string) => void) | undefined

function emit(): void {
  for (const listener of listeners) listener()
}

export function openCompose(defaultTarget?: string): void {
  state = { open: true, defaultTarget }
  emit()
}

export function closeCompose(): void {
  if (!state.open) return
  state = { open: false }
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

export function resetComposeOverlayStoreCache(): void {
  state = { open: false }
  onPostedRef = undefined
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useComposeOverlay(): ComposeOverlayState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state
  )
}
