import { useCallback, useSyncExternalStore } from "react"
import type { ActiveCall } from "@threahq/types"

interface ActiveCallEntry extends ActiveCall {
  participantUserIds: string[]
}

const workspaces = new Map<string, Map<string, ActiveCallEntry>>()

const keyListeners = new Map<string, Set<() => void>>()
const rootSnapshots = new Map<string, ActiveCallEntry[]>()
const callSnapshots = new Map<string, ActiveCallEntry | null>()

const EMPTY: readonly ActiveCallEntry[] = Object.freeze([])

function rootKey(workspaceId: string, rootStreamId: string): string {
  return `${workspaceId}:root:${rootStreamId}`
}
function callKey(workspaceId: string, callId: string): string {
  return `${workspaceId}:call:${callId}`
}

function notify(key: string): void {
  for (const listener of keyListeners.get(key) ?? []) listener()
}

function isLive(entry: ActiveCallEntry): boolean {
  return entry.participantCount > 0
}

function sameEntry(a: ActiveCallEntry | null, b: ActiveCallEntry | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.callId === b.callId &&
    a.mode === b.mode &&
    a.participantCount === b.participantCount &&
    a.participantUserIds.length === b.participantUserIds.length &&
    a.participantUserIds.every((id, i) => id === b.participantUserIds[i])
  )
}

function sameRoot(a: readonly ActiveCallEntry[], b: readonly ActiveCallEntry[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!sameEntry(a[i], b[i])) return false
  return true
}

function recomputeCall(workspaceId: string, callId: string): void {
  const key = callKey(workspaceId, callId)
  const entry = workspaces.get(workspaceId)?.get(callId) ?? null
  const prev = callSnapshots.get(key)
  if (entry === null) {
    if (prev === undefined) return
    callSnapshots.delete(key)
  } else {
    if (prev !== undefined && sameEntry(prev, entry)) return
    callSnapshots.set(key, entry)
  }
  notify(key)
}

function recomputeRoot(workspaceId: string, rootStreamId: string): void {
  const key = rootKey(workspaceId, rootStreamId)
  const calls = [...(workspaces.get(workspaceId)?.values() ?? [])]
    .filter((entry) => entry.rootStreamId === rootStreamId && isLive(entry))
    .sort((a, b) => a.callId.localeCompare(b.callId))
  const prev = rootSnapshots.get(key)
  if (calls.length === 0) {
    if (prev === undefined) return
    rootSnapshots.delete(key)
  } else {
    if (prev && sameRoot(prev, calls)) return
    rootSnapshots.set(key, calls)
  }
  notify(key)
}

function recompute(workspaceId: string, entry: ActiveCallEntry): void {
  recomputeCall(workspaceId, entry.callId)
  recomputeRoot(workspaceId, entry.rootStreamId)
}

export function seedActiveCalls(workspaceId: string, calls: ActiveCall[]): void {
  const previous = workspaces.get(workspaceId)
  const affectedRoots = new Set<string>()
  const affectedCalls = new Set<string>()
  for (const entry of previous?.values() ?? []) {
    affectedRoots.add(entry.rootStreamId)
    affectedCalls.add(entry.callId)
  }
  const next = new Map<string, ActiveCallEntry>()
  for (const call of calls) {
    const prior = previous?.get(call.callId)
    next.set(call.callId, { ...call, participantUserIds: prior?.participantUserIds ?? [] })
    affectedRoots.add(call.rootStreamId)
    affectedCalls.add(call.callId)
  }
  workspaces.set(workspaceId, next)
  for (const callId of affectedCalls) recomputeCall(workspaceId, callId)
  for (const root of affectedRoots) recomputeRoot(workspaceId, root)
}

export function upsertActiveCall(workspaceId: string, call: ActiveCall & { participantUserIds?: string[] }): void {
  let ws = workspaces.get(workspaceId)
  if (!ws) {
    ws = new Map()
    workspaces.set(workspaceId, ws)
  }
  const existing = ws.get(call.callId)
  const entry: ActiveCallEntry = {
    callId: call.callId,
    streamId: call.streamId,
    rootStreamId: call.rootStreamId,
    mode: call.mode,
    participantCount: call.participantCount,
    participantUserIds: call.participantUserIds ?? existing?.participantUserIds ?? [],
  }
  ws.set(call.callId, entry)
  recompute(workspaceId, entry)
}

export function updateCallParticipants(
  workspaceId: string,
  args: { callId: string; streamId: string; participantCount: number; participantUserIds: string[] }
): void {
  const ws = workspaces.get(workspaceId)
  const existing = ws?.get(args.callId)
  if (!ws || !existing) return
  const entry: ActiveCallEntry = {
    ...existing,
    participantCount: args.participantCount,
    participantUserIds: args.participantUserIds,
  }
  ws.set(args.callId, entry)
  recompute(workspaceId, entry)
}

export function removeActiveCall(workspaceId: string, callId: string): void {
  const ws = workspaces.get(workspaceId)
  const existing = ws?.get(callId)
  if (!ws || !existing) return
  ws.delete(callId)
  recompute(workspaceId, existing)
}

export function getActiveCall(workspaceId: string, callId: string): ActiveCallEntry | null {
  const entry = workspaces.get(workspaceId)?.get(callId) ?? null
  return entry && isLive(entry) ? entry : null
}

function subscribeKey(key: string, onChange: () => void): () => void {
  let set = keyListeners.get(key)
  if (!set) {
    set = new Set()
    keyListeners.set(key, set)
  }
  set.add(onChange)
  return () => {
    set.delete(onChange)
    if (set.size === 0) keyListeners.delete(key)
  }
}

export function useActiveCall(workspaceId: string | undefined, callId: string | undefined): ActiveCallEntry | null {
  const subscribe = useCallback(
    (onChange: () => void) => (workspaceId && callId ? subscribeKey(callKey(workspaceId, callId), onChange) : () => {}),
    [workspaceId, callId]
  )
  const getSnapshot = useCallback(
    () => (workspaceId && callId ? getActiveCall(workspaceId, callId) : null),
    [workspaceId, callId]
  )
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function useActiveCallsForStream(
  workspaceId: string | undefined,
  rootStreamId: string | undefined
): readonly ActiveCallEntry[] {
  const subscribe = useCallback(
    (onChange: () => void) =>
      workspaceId && rootStreamId ? subscribeKey(rootKey(workspaceId, rootStreamId), onChange) : () => {},
    [workspaceId, rootStreamId]
  )
  const getSnapshot = useCallback(
    () => (workspaceId && rootStreamId ? (rootSnapshots.get(rootKey(workspaceId, rootStreamId)) ?? EMPTY) : EMPTY),
    [workspaceId, rootStreamId]
  )
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function resetActiveCallsStore(): void {
  workspaces.clear()
  keyListeners.clear()
  rootSnapshots.clear()
  callSnapshots.clear()
}
