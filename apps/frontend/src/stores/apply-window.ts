import { useRef, useSyncExternalStore } from "react"

let depth = 0
const listeners = new Set<() => void>()

function notifyTransition(): void {
  for (const listener of listeners) listener()
}

export function beginApplyWindow(): void {
  depth += 1
  if (depth === 1) notifyTransition()
}

export function endApplyWindow(): void {
  if (depth === 0) return
  depth -= 1
  if (depth === 0) notifyTransition()
}

export function isApplyWindowOpen(): boolean {
  return depth > 0
}

export function subscribeApplyWindow(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useApplyWindowOpen(): boolean {
  return useSyncExternalStore(subscribeApplyWindow, isApplyWindowOpen, isApplyWindowOpen)
}

export function useBatchedValue<T>(value: T, resetKey?: unknown): T {
  const open = useApplyWindowOpen()
  const held = useRef(value)
  const heldKey = useRef(resetKey)
  const primed = useRef(false)
  if (!open || !primed.current || heldKey.current !== resetKey) {
    held.current = value
    heldKey.current = resetKey
  }
  if (!open) primed.current = true
  return held.current
}

let pendingReads = 0
let readsEpoch = 0

export function trackPendingRead(): () => void {
  pendingReads += 1
  const epoch = readsEpoch
  let released = false
  return () => {
    if (released || epoch !== readsEpoch) return
    released = true
    pendingReads -= 1
  }
}

export function trackRead<T>(read: () => Promise<T>): Promise<T> {
  return read().finally(trackPendingRead())
}

const READS_SETTLE_DEADLINE_MS = 2000

export async function whenReadsSettled(): Promise<void> {
  const deadline = Date.now() + READS_SETTLE_DEADLINE_MS
  let quietTurns = 0
  while (quietTurns < 2 && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    quietTurns = pendingReads === 0 ? quietTurns + 1 : 0
  }
}

export function resetApplyWindow(): void {
  const wasOpen = depth > 0
  depth = 0
  pendingReads = 0
  readsEpoch += 1
  if (wasOpen) notifyTransition()
}
