import { useSyncExternalStore } from "react"

interface ComposeOverlayState {
  open: boolean
  focusRequest: number
}

const CLOSED: ComposeOverlayState = { open: false, focusRequest: 0 }
let state: ComposeOverlayState = CLOSED
let focusRequests = 0
const listeners = new Set<() => void>()

let onPostedRef: ((conversationId?: string) => void) | undefined

function emit(): void {
  for (const listener of listeners) listener()
}

export function openCompose({ focusEditor = false }: { focusEditor?: boolean } = {}): void {
  if (state.open && !focusEditor) return
  state = { open: true, focusRequest: focusEditor ? ++focusRequests : 0 }
  emit()
}

export function closeCompose(): void {
  if (!state.open) return
  state = CLOSED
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
  state = CLOSED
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
