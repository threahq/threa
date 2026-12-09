import { useCallback, useMemo, useRef, useSyncExternalStore } from "react"
import { StreamTypes } from "@threahq/types"
import type { ActiveAgentSession, AgentStepType, StreamEvent, StreamType } from "@threahq/types"
import { deriveAgentSessionLifecycle, type AgentSessionLifecycle } from "@/lib/agent-session-lifecycle"

const workspaces = new Map<string, Map<string, ActiveAgentSession>>()
const TERMINAL_FENCE_LIMIT = 1024
const terminalSessions = new Map<string, Set<string>>()

const sessionListeners = new Map<string, Set<() => void>>()

const EMPTY: readonly ActiveAgentSession[] = Object.freeze([])

function subKey(workspaceId: string, id: string): string {
  return `${workspaceId}:${id}`
}

type SessionIndex = {
  keysOf: (session: ActiveAgentSession) => readonly string[]
  equal: (a: ActiveAgentSession, b: ActiveAgentSession) => boolean
  listeners: Map<string, Set<() => void>>
  snapshots: Map<string, ActiveAgentSession[]>
}

const byStream: SessionIndex = {
  keysOf: (session) => [session.streamId],
  equal: sameSessionIdentity,
  listeners: new Map(),
  snapshots: new Map(),
}

const byAnchor: SessionIndex = {
  keysOf: anchorKeysOf,
  equal: sameSession,
  listeners: new Map(),
  snapshots: new Map(),
}

const INDEXES = [byStream, byAnchor] as const

const activeStreamIdSnapshots = new Map<string, ReadonlySet<string>>()
const activeStreamIdListeners = new Set<() => void>()
const EMPTY_IDS: ReadonlySet<string> = new Set()

function invalidateActiveStreamIds(workspaceId: string): void {
  activeStreamIdSnapshots.delete(workspaceId)
  for (const listener of activeStreamIdListeners) listener()
}

function readActiveStreamIds(workspaceId: string): ReadonlySet<string> {
  const cached = activeStreamIdSnapshots.get(workspaceId)
  if (cached) return cached
  const sessions = workspaces.get(workspaceId)
  const ids = sessions?.size ? new Set([...sessions.values()].map((session) => session.streamId)) : EMPTY_IDS
  activeStreamIdSnapshots.set(workspaceId, ids)
  return ids
}

function anchorKeysOf(session: ActiveAgentSession): string[] {
  const ids: string[] = []
  if (session.parentAnchorId) ids.push(session.parentAnchorId)
  if (session.triggerMessageId && session.triggerMessageId !== session.parentAnchorId) {
    ids.push(session.triggerMessageId)
  }
  return ids
}

function sameSession(a: ActiveAgentSession, b: ActiveAgentSession): boolean {
  return (
    a.sessionId === b.sessionId &&
    a.streamId === b.streamId &&
    a.rootStreamId === b.rootStreamId &&
    a.personaName === b.personaName &&
    a.parentAnchorId === b.parentAnchorId &&
    a.triggerMessageId === b.triggerMessageId &&
    a.currentStepType === b.currentStepType &&
    a.stepCount === b.stepCount &&
    a.messageCount === b.messageCount &&
    a.substep === b.substep
  )
}

function sameSessionIdentity(a: ActiveAgentSession, b: ActiveAgentSession): boolean {
  return (
    a.sessionId === b.sessionId &&
    a.streamId === b.streamId &&
    a.rootStreamId === b.rootStreamId &&
    a.personaName === b.personaName &&
    a.parentAnchorId === b.parentAnchorId &&
    a.triggerMessageId === b.triggerMessageId
  )
}

function sameSessionChip(a: ActiveAgentSession, b: ActiveAgentSession): boolean {
  return a.sessionId === b.sessionId && a.personaName === b.personaName && a.stepCount === b.stepCount
}

function sameList(
  a: readonly ActiveAgentSession[],
  b: readonly ActiveAgentSession[],
  equal: (x: ActiveAgentSession, y: ActiveAgentSession) => boolean
): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i] && !equal(a[i], b[i])) return false
  }
  return true
}

function notifySession(workspaceId: string, sessionId: string): void {
  for (const listener of sessionListeners.get(subKey(workspaceId, sessionId)) ?? []) listener()
}

function isTerminalSession(workspaceId: string, sessionId: string): boolean {
  return terminalSessions.get(workspaceId)?.has(sessionId) ?? false
}

function markTerminalSession(workspaceId: string, sessionId: string): void {
  let sessions = terminalSessions.get(workspaceId)
  if (!sessions) {
    sessions = new Set()
    terminalSessions.set(workspaceId, sessions)
  }
  sessions.delete(sessionId)
  sessions.add(sessionId)
  if (sessions.size <= TERMINAL_FENCE_LIMIT) return
  const oldest = sessions.values().next().value
  if (oldest !== undefined) sessions.delete(oldest)
}

function recompute(index: SessionIndex, workspaceId: string, id: string): void {
  const key = subKey(workspaceId, id)
  const sessions = [...(workspaces.get(workspaceId)?.values() ?? [])]
    .filter((entry) => index.keysOf(entry).includes(id))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))

  const prev = index.snapshots.get(key)
  if (sessions.length === 0) {
    if (prev === undefined) return
    index.snapshots.delete(key)
  } else {
    if (prev && sameList(prev, sessions, index.equal)) return
    index.snapshots.set(key, sessions)
  }
  if (index === byStream && (prev === undefined || sessions.length === 0)) invalidateActiveStreamIds(workspaceId)
  for (const listener of index.listeners.get(key) ?? []) listener()
}

function recomputeFor(workspaceId: string, entries: readonly (ActiveAgentSession | undefined)[]): void {
  for (const index of INDEXES) {
    const ids = new Set<string>()
    for (const entry of entries) {
      if (!entry) continue
      for (const id of index.keysOf(entry)) ids.add(id)
    }
    for (const id of ids) recompute(index, workspaceId, id)
  }
}

export function seedAgentActivity(workspaceId: string, sessions: ActiveAgentSession[]): void {
  const previous = workspaces.get(workspaceId)
  const next = new Map<string, ActiveAgentSession>()
  const affectedSessions = new Set<string>(previous?.keys() ?? [])
  for (const session of sessions) {
    if (isTerminalSession(workspaceId, session.sessionId)) continue
    const existing = previous?.get(session.sessionId)
    next.set(session.sessionId, {
      ...session,
      parentAnchorId: session.parentAnchorId ?? existing?.parentAnchorId ?? null,
      triggerMessageId: session.triggerMessageId ?? existing?.triggerMessageId,
      currentStepType: session.currentStepType ?? existing?.currentStepType,
      stepCount: session.stepCount ?? existing?.stepCount,
      messageCount: session.messageCount ?? existing?.messageCount,
      substep: session.substep ?? existing?.substep,
    })
    affectedSessions.add(session.sessionId)
  }
  workspaces.set(workspaceId, next)

  recomputeFor(workspaceId, [...(previous?.values() ?? []), ...next.values()])
  for (const sessionId of affectedSessions) notifySession(workspaceId, sessionId)
}

export function upsertAgentSession(workspaceId: string, session: ActiveAgentSession): void {
  if (isTerminalSession(workspaceId, session.sessionId)) return
  let ws = workspaces.get(workspaceId)
  if (!ws) {
    ws = new Map()
    workspaces.set(workspaceId, ws)
  }
  const existing = ws.get(session.sessionId)
  const next: ActiveAgentSession = {
    ...session,
    parentAnchorId: session.parentAnchorId ?? existing?.parentAnchorId ?? null,
    triggerMessageId: session.triggerMessageId ?? existing?.triggerMessageId,
    currentStepType: session.currentStepType ?? existing?.currentStepType,
    stepCount:
      session.stepCount === undefined || existing?.stepCount === undefined
        ? (session.stepCount ?? existing?.stepCount)
        : Math.max(session.stepCount, existing.stepCount),
    messageCount:
      session.messageCount === undefined || existing?.messageCount === undefined
        ? (session.messageCount ?? existing?.messageCount)
        : Math.max(session.messageCount, existing.messageCount),
    substep: session.substep ?? existing?.substep,
  }
  if (existing && sameSession(existing, next)) return
  ws.set(session.sessionId, next)
  recomputeFor(workspaceId, [existing, next])
  notifySession(workspaceId, next.sessionId)
}

export function updateAgentSessionProgress(
  workspaceId: string,
  sessionId: string,
  progress: {
    stepCount?: number
    messageCount?: number
    substep?: string | null
    currentStepType?: AgentStepType
  }
): void {
  const ws = workspaces.get(workspaceId)
  const existing = ws?.get(sessionId)
  if (!ws || !existing) return
  const stepCount = progress.stepCount ?? existing.stepCount
  const stepAdvanced = progress.stepCount !== undefined && progress.stepCount !== existing.stepCount
  let substep = existing.substep
  if (progress.substep !== undefined) substep = progress.substep
  else if (stepAdvanced) substep = null
  const next: ActiveAgentSession = {
    ...existing,
    currentStepType: progress.currentStepType ?? existing.currentStepType,
    stepCount,
    messageCount: progress.messageCount ?? existing.messageCount,
    substep,
  }
  if (sameSession(existing, next)) return
  ws.set(sessionId, next)
  recomputeFor(workspaceId, [existing, next])
  notifySession(workspaceId, sessionId)
}

export function clearAgentSession(workspaceId: string, sessionId: string): void {
  const ws = workspaces.get(workspaceId)
  const existing = ws?.get(sessionId)
  if (!ws || !existing) return
  ws.delete(sessionId)
  recomputeFor(workspaceId, [existing])
  notifySession(workspaceId, sessionId)
}

export function removeAgentSession(workspaceId: string, sessionId: string): void {
  markTerminalSession(workspaceId, sessionId)
  clearAgentSession(workspaceId, sessionId)
}

export type AgentActivityStreamContext = {
  streamId: string
  rootStreamId: string
  parentAnchorId: string | null
}

export function agentActivityStreamContext(stream: {
  id: string
  type: StreamType
  rootStreamId: string | null
  parentAnchorId?: string | null
  parentMessageId?: string | null
}): AgentActivityStreamContext {
  const anchored = stream.type === StreamTypes.THREAD
  return {
    streamId: stream.id,
    rootStreamId: stream.rootStreamId ?? stream.id,
    parentAnchorId: anchored ? (stream.parentAnchorId ?? stream.parentMessageId ?? null) : null,
  }
}

export function reconcileAgentActivityFromStreamEvents(
  workspaceId: string,
  context: AgentActivityStreamContext,
  events: readonly StreamEvent[]
): void {
  reconcileAgentActivityFromStreamLifecycle(workspaceId, context, deriveAgentSessionLifecycle(events))
}

export function removeTerminatedAgentActivity(workspaceId: string, lifecycle: AgentSessionLifecycle): void {
  for (const sessionId of lifecycle.terminated) removeAgentSession(workspaceId, sessionId)
}

export function reconcileAgentActivityFromStreamLifecycle(
  workspaceId: string,
  context: AgentActivityStreamContext,
  lifecycle: AgentSessionLifecycle
): void {
  removeTerminatedAgentActivity(workspaceId, lifecycle)
  for (const session of lifecycle.running.values()) {
    upsertAgentSession(workspaceId, {
      sessionId: session.sessionId,
      streamId: context.streamId,
      rootStreamId: context.rootStreamId,
      parentAnchorId: context.parentAnchorId,
      triggerMessageId: session.triggerMessageId,
      personaName: session.personaName,
      startedAt: session.startedAt,
      currentStepType: session.currentStepType,
      stepCount: session.stepCount,
      messageCount: session.messageCount,
    })
  }
}

export function hasAgentSession(workspaceId: string, sessionId: string): boolean {
  return workspaces.get(workspaceId)?.has(sessionId) ?? false
}

function readIndex(index: SessionIndex, workspaceId: string, id: string): readonly ActiveAgentSession[] {
  return index.snapshots.get(subKey(workspaceId, id)) ?? EMPTY
}

function useIndex(
  index: SessionIndex,
  workspaceId: string | undefined,
  id: string | undefined
): readonly ActiveAgentSession[] {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!workspaceId || !id) return () => {}
      const key = subKey(workspaceId, id)
      let set = index.listeners.get(key)
      if (!set) {
        set = new Set()
        index.listeners.set(key, set)
      }
      set.add(onChange)
      return () => {
        set.delete(onChange)
        if (set.size === 0) index.listeners.delete(key)
      }
    },
    [index, workspaceId, id]
  )
  const getSnapshot = useCallback(
    () => (workspaceId && id ? readIndex(index, workspaceId, id) : EMPTY),
    [index, workspaceId, id]
  )
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function getAgentActivityForStream(workspaceId: string, streamId: string): readonly ActiveAgentSession[] {
  return readIndex(byStream, workspaceId, streamId)
}

export function useAgentActivityForStream(
  workspaceId: string | undefined,
  streamId: string | undefined
): readonly ActiveAgentSession[] {
  return useIndex(byStream, workspaceId, streamId)
}

function subscribeActiveStreamIds(onChange: () => void): () => void {
  activeStreamIdListeners.add(onChange)
  return () => activeStreamIdListeners.delete(onChange)
}

export function useAgentActiveStreamIds(workspaceId: string): ReadonlySet<string> {
  const getSnapshot = useCallback(() => readActiveStreamIds(workspaceId), [workspaceId])
  return useSyncExternalStore(subscribeActiveStreamIds, getSnapshot)
}

export function getAgentActivityForAnchor(workspaceId: string, anchorId: string): readonly ActiveAgentSession[] {
  return readIndex(byAnchor, workspaceId, anchorId)
}

export function useAgentActivityForAnchor(
  workspaceId: string | undefined,
  anchorId: string | undefined
): readonly ActiveAgentSession[] {
  return useIndex(byAnchor, workspaceId, anchorId)
}

export function getAgentSession(workspaceId: string, sessionId: string): ActiveAgentSession | undefined {
  return workspaces.get(workspaceId)?.get(sessionId)
}

function subscribeSessions(workspaceId: string | undefined, sessionIds: readonly string[]) {
  return (onChange: () => void) => {
    if (!workspaceId) return () => {}
    const keys = sessionIds.map((id) => subKey(workspaceId, id))
    for (const key of keys) {
      let set = sessionListeners.get(key)
      if (!set) {
        set = new Set()
        sessionListeners.set(key, set)
      }
      set.add(onChange)
    }
    return () => {
      for (const key of keys) {
        const set = sessionListeners.get(key)
        if (!set) continue
        set.delete(onChange)
        if (set.size === 0) sessionListeners.delete(key)
      }
    }
  }
}

export function useAgentSessionActivity(
  workspaceId: string | undefined,
  sessionId: string | null | undefined
): ActiveAgentSession | undefined {
  const ids = useMemo(() => (sessionId ? [sessionId] : []), [sessionId])
  const subscribe = useMemo(() => subscribeSessions(workspaceId, ids), [workspaceId, ids])
  const getSnapshot = useCallback(
    () => (workspaceId && sessionId ? getAgentSession(workspaceId, sessionId) : undefined),
    [workspaceId, sessionId]
  )
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function useAgentSessionActivities(
  workspaceId: string | undefined,
  sessionIds: readonly string[]
): readonly ActiveAgentSession[] {
  const key = sessionIds.join(",")
  const ids = useMemo(() => (key ? key.split(",") : []), [key])
  const subscribe = useMemo(() => subscribeSessions(workspaceId, ids), [workspaceId, ids])
  const cache = useRef<readonly ActiveAgentSession[]>(EMPTY)
  const getSnapshot = useCallback(() => {
    const next = workspaceId
      ? ids
          .map((id) => getAgentSession(workspaceId, id))
          .filter((entry): entry is ActiveAgentSession => entry !== undefined)
          .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      : []
    if (next.length === 0) {
      cache.current = EMPTY
      return EMPTY
    }
    if (sameList(cache.current, next, sameSessionChip)) return cache.current
    cache.current = next
    return next
  }, [workspaceId, ids])
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function resetAgentActivityStore(): void {
  workspaces.clear()
  terminalSessions.clear()
  for (const index of INDEXES) {
    index.listeners.clear()
    index.snapshots.clear()
  }
  sessionListeners.clear()
  activeStreamIdSnapshots.clear()
  activeStreamIdListeners.clear()
}
