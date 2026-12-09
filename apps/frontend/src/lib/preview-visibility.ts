export const PREVIEW_VISIBILITY_FLUSH_MS = 10_000
const LEADING_FLUSH_MS = 1_000

type Emitter = (workspaceId: string, previewIds: string[]) => void

const visibleByWorkspace = new Map<string, Set<string>>()
let emitter: Emitter | null = null
let intervalId: ReturnType<typeof setInterval> | null = null
let leadingId: ReturnType<typeof setTimeout> | null = null

export function setPreviewVisibilityEmitter(next: Emitter | null): void {
  emitter = next
  syncTimer()
}

export function reportPreviewVisible(workspaceId: string, previewId: string): void {
  const hadAny = visibleByWorkspace.size > 0
  let set = visibleByWorkspace.get(workspaceId)
  if (!set) {
    set = new Set()
    visibleByWorkspace.set(workspaceId, set)
  }
  set.add(previewId)
  if (!hadAny && leadingId === null) {
    leadingId = setTimeout(() => {
      leadingId = null
      flush()
    }, LEADING_FLUSH_MS)
  }
  syncTimer()
}

export function reportPreviewHidden(workspaceId: string, previewId: string): void {
  const set = visibleByWorkspace.get(workspaceId)
  if (!set) return
  set.delete(previewId)
  if (set.size === 0) visibleByWorkspace.delete(workspaceId)
  syncTimer()
}

export function flushPreviewVisibilityForTest(): void {
  flush()
}

export function resetPreviewVisibility(): void {
  visibleByWorkspace.clear()
  emitter = null
  if (leadingId !== null) {
    clearTimeout(leadingId)
    leadingId = null
  }
  syncTimer()
}

function syncTimer(): void {
  const shouldRun = emitter !== null && visibleByWorkspace.size > 0
  if (shouldRun && intervalId === null) {
    intervalId = setInterval(flush, PREVIEW_VISIBILITY_FLUSH_MS)
  } else if (!shouldRun && intervalId !== null) {
    clearInterval(intervalId)
    intervalId = null
  }
}

function flush(): void {
  if (!emitter) return
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return
  for (const [workspaceId, ids] of visibleByWorkspace) {
    if (ids.size > 0) emitter(workspaceId, [...ids])
  }
}
