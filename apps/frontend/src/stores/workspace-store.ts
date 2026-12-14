import { useCallback, useMemo, useRef, useSyncExternalStore } from "react"
import { replaceEqualDeep } from "@tanstack/react-query"
import { useBatchedValue } from "./apply-window"
import {
  getWorkspaceTableSnapshot,
  subscribeWorkspaceTable,
  type WorkspaceTableKey,
  type WorkspaceTableRowTypes,
} from "./workspace-table-registry"
import { useStreamFromStore } from "./stream-store"
import * as streamNameCache from "@/lib/crypto/stream-name-cache"
import {
  getActiveDb,
  type CachedWorkspace,
  type CachedWorkspaceUser,
  type CachedStream,
  type CachedStreamMembership,
  type CachedStreamReadState,
  type CachedDmPeer,
  type CachedPersona,
  type CachedBot,
  type CachedActorCopy,
  type CachedLabel,
  type CachedLabelAssignment,
  type CachedUnreadState,
  type CachedUserPreferences,
  type CachedSidebarConfig,
  type CachedWorkspaceMetadata,
} from "@/db"

export type { CachedBot, CachedPersona, CachedStream, CachedUnreadState } from "@/db"

const cache = {
  workspaces: new Map<string, CachedWorkspace>(),
  users: new Map<string, CachedWorkspaceUser[]>(),
  streams: new Map<string, CachedStream[]>(),
  memberships: new Map<string, CachedStreamMembership[]>(),
  readStates: new Map<string, CachedStreamReadState[]>(),
  dmPeers: new Map<string, CachedDmPeer[]>(),
  personas: new Map<string, CachedPersona[]>(),
  bots: new Map<string, CachedBot[]>(),
  actorCopies: new Map<string, CachedActorCopy[]>(),
  labels: new Map<string, CachedLabel[]>(),
  labelAssignments: new Map<string, CachedLabelAssignment[]>(),
  unreadState: new Map<string, CachedUnreadState>(),
  userPreferences: new Map<string, CachedUserPreferences>(),
  sidebarConfig: new Map<string, CachedSidebarConfig>(),
  metadata: new Map<string, CachedWorkspaceMetadata>(),
}

const cacheVersion = new Map<string, number>()

const cacheSignal = new Map<string, number>()
const cacheListeners = new Map<string, Set<() => void>>()

function emitWorkspaceCacheChange(workspaceId: string): void {
  const listeners = cacheListeners.get(workspaceId)
  if (!listeners) return
  for (const listener of listeners) listener()
}

export function subscribeWorkspaceCache(workspaceId: string | undefined, listener: () => void): () => void {
  if (!workspaceId) return () => {}

  let listeners = cacheListeners.get(workspaceId)
  if (!listeners) {
    listeners = new Set()
    cacheListeners.set(workspaceId, listeners)
  }

  listeners.add(listener)
  return () => {
    const currentListeners = cacheListeners.get(workspaceId)
    if (!currentListeners) return
    currentListeners.delete(listener)
    if (currentListeners.size === 0) {
      cacheListeners.delete(workspaceId)
    }
  }
}

function getWorkspaceCacheSnapshot(workspaceId: string | undefined): number {
  return workspaceId ? (cacheSignal.get(workspaceId) ?? 0) : 0
}

function publishWorkspaceCache(workspaceId: string): void {
  cacheSignal.set(workspaceId, (cacheSignal.get(workspaceId) ?? 0) + 1)
  emitWorkspaceCacheChange(workspaceId)
}

function useWorkspaceCacheSignal(workspaceId: string | undefined, active: boolean): number {
  const subscribe = useCallback(
    (listener: () => void) => (active ? subscribeWorkspaceCache(workspaceId, listener) : () => {}),
    [workspaceId, active]
  )
  const getSnapshot = useCallback(() => (active ? getWorkspaceCacheSnapshot(workspaceId) : 0), [workspaceId, active])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function hasSeededWorkspaceCache(workspaceId: string): boolean {
  return (
    cache.workspaces.has(workspaceId) &&
    cache.users.has(workspaceId) &&
    cache.streams.has(workspaceId) &&
    cache.memberships.has(workspaceId) &&
    cache.dmPeers.has(workspaceId) &&
    cache.personas.has(workspaceId) &&
    cache.bots.has(workspaceId) &&
    cache.unreadState.has(workspaceId) &&
    cache.metadata.has(workspaceId)
  )
}

export function resetWorkspaceStoreCache(): void {
  const workspaceIds = new Set([...cacheVersion.keys(), ...cacheSignal.keys(), ...cacheListeners.keys()])
  cache.workspaces.clear()
  cache.users.clear()
  cache.streams.clear()
  cache.memberships.clear()
  cache.readStates.clear()
  cache.dmPeers.clear()
  cache.personas.clear()
  cache.bots.clear()
  cache.actorCopies.clear()
  cache.labels.clear()
  cache.labelAssignments.clear()
  cache.unreadState.clear()
  cache.userPreferences.clear()
  cache.sidebarConfig.clear()
  cache.metadata.clear()
  cacheVersion.clear()
  nameOverlayMemo.clear()
  for (const workspaceId of workspaceIds) {
    publishWorkspaceCache(workspaceId)
  }
}

export async function seedCacheFromIdb(workspaceId: string): Promise<boolean> {
  const database = getActiveDb()
  const versionBefore = cacheVersion.get(workspaceId) ?? 0

  const [
    workspace,
    users,
    streams,
    memberships,
    readStates,
    dmPeers,
    personas,
    bots,
    actorCopies,
    labels,
    labelAssignments,
    unreadState,
    prefs,
    sidebarConfig,
    metadata,
  ] = await Promise.all([
    database.workspaces.get(workspaceId),
    database.workspaceUsers.where("workspaceId").equals(workspaceId).toArray(),
    database.streams.where("workspaceId").equals(workspaceId).toArray(),
    database.streamMemberships.where("workspaceId").equals(workspaceId).toArray(),
    database.streamReadState.where("workspaceId").equals(workspaceId).toArray(),
    database.dmPeers.where("workspaceId").equals(workspaceId).toArray(),
    database.personas.where("workspaceId").equals(workspaceId).toArray(),
    database.bots.where("workspaceId").equals(workspaceId).toArray(),
    database.actorCopies.where("workspaceId").equals(workspaceId).toArray(),
    database.labels.where("workspaceId").equals(workspaceId).toArray(),
    database.labelAssignments.where("workspaceId").equals(workspaceId).toArray(),
    database.unreadState.get(workspaceId),
    database.userPreferences.get(workspaceId),
    database.sidebarConfigs.get(workspaceId),
    database.workspaceMetadata.get(workspaceId),
  ])

  if (getActiveDb() !== database) return false

  if (!workspace) return false

  if ((cacheVersion.get(workspaceId) ?? 0) !== versionBefore) {
    publishWorkspaceCache(workspaceId)
    return true
  }

  seedWorkspaceCache(workspaceId, {
    workspace,
    users,
    streams,
    memberships,
    readStates,
    dmPeers,
    personas,
    bots,
    actorCopies,
    labels,
    labelAssignments,
    unreadState,
    userPreferences: prefs,
    sidebarConfig,
    metadata,
  })

  return true
}

export function seedWorkspaceCache(
  workspaceId: string,
  data: {
    workspace: CachedWorkspace
    users: CachedWorkspaceUser[]
    streams: CachedStream[]
    memberships: CachedStreamMembership[]
    readStates?: CachedStreamReadState[]
    dmPeers: CachedDmPeer[]
    personas: CachedPersona[]
    bots: CachedBot[]
    actorCopies?: CachedActorCopy[]
    labels?: CachedLabel[]
    labelAssignments?: CachedLabelAssignment[]
    unreadState?: CachedUnreadState
    userPreferences?: CachedUserPreferences
    sidebarConfig?: CachedSidebarConfig
    metadata?: CachedWorkspaceMetadata
  },
  options?: { publish?: boolean }
): void {
  cacheVersion.set(workspaceId, (cacheVersion.get(workspaceId) ?? 0) + 1)
  cache.workspaces.set(workspaceId, data.workspace)
  cache.users.set(workspaceId, data.users)
  cache.streams.set(workspaceId, data.streams)
  cache.memberships.set(workspaceId, data.memberships)
  if (data.readStates) cache.readStates.set(workspaceId, data.readStates)
  cache.dmPeers.set(workspaceId, data.dmPeers)
  cache.personas.set(workspaceId, data.personas)
  cache.bots.set(workspaceId, data.bots)
  if (data.actorCopies) cache.actorCopies.set(workspaceId, data.actorCopies)
  if (data.labels) cache.labels.set(workspaceId, data.labels)
  if (data.labelAssignments) cache.labelAssignments.set(workspaceId, data.labelAssignments)
  if (data.unreadState) cache.unreadState.set(workspaceId, data.unreadState)
  if (data.userPreferences) cache.userPreferences.set(workspaceId, data.userPreferences)
  if (data.sidebarConfig) cache.sidebarConfig.set(workspaceId, data.sidebarConfig)
  if (data.metadata) cache.metadata.set(workspaceId, data.metadata)
  if (options?.publish !== false) publishWorkspaceCache(workspaceId)
}

export function getCachedWorkspaceTables(workspaceId: string): {
  users?: CachedWorkspaceUser[]
  streams?: CachedStream[]
  memberships?: CachedStreamMembership[]
  readStates?: CachedStreamReadState[]
  dmPeers?: CachedDmPeer[]
  personas?: CachedPersona[]
  bots?: CachedBot[]
  actorCopies?: CachedActorCopy[]
  labels?: CachedLabel[]
  labelAssignments?: CachedLabelAssignment[]
} {
  return {
    users: cache.users.get(workspaceId),
    streams: cache.streams.get(workspaceId),
    memberships: cache.memberships.get(workspaceId),
    readStates: cache.readStates.get(workspaceId),
    dmPeers: cache.dmPeers.get(workspaceId),
    personas: cache.personas.get(workspaceId),
    bots: cache.bots.get(workspaceId),
    actorCopies: cache.actorCopies.get(workspaceId),
    labels: cache.labels.get(workspaceId),
    labelAssignments: cache.labelAssignments.get(workspaceId),
  }
}

export function upsertWorkspaceUserInCache(workspaceId: string, user: CachedWorkspaceUser): void {
  const current = cache.users.get(workspaceId)
  if (!current) return
  const exists = current.some((u) => u.id === user.id)
  cache.users.set(workspaceId, exists ? current.map((u) => (u.id === user.id ? user : u)) : [...current, user])
  cacheVersion.set(workspaceId, (cacheVersion.get(workspaceId) ?? 0) + 1)
  publishWorkspaceCache(workspaceId)
}

export function replaceWorkspaceUsersInCache(workspaceId: string, users: CachedWorkspaceUser[]): void {
  if (!cache.users.has(workspaceId)) return
  cache.users.set(workspaceId, users)
  cacheVersion.set(workspaceId, (cacheVersion.get(workspaceId) ?? 0) + 1)
  publishWorkspaceCache(workspaceId)
}

const EMPTY_ROWS: never[] = []

function useWorkspaceTable<K extends WorkspaceTableKey>(
  workspaceId: string | undefined,
  tableKey: K
): WorkspaceTableRowTypes[K][] | undefined {
  const subscribe = useCallback(
    (listener: () => void) => (workspaceId ? subscribeWorkspaceTable(workspaceId, tableKey, listener) : () => {}),
    [workspaceId, tableKey]
  )
  const getSnapshot = useCallback(
    () => (workspaceId ? getWorkspaceTableSnapshot(workspaceId, tableKey) : undefined),
    [workspaceId, tableKey]
  )
  const live = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  useWorkspaceCacheSignal(workspaceId, live === undefined)
  return live
}

function useArrayStoreHook<K extends WorkspaceTableKey>(
  workspaceId: string | undefined,
  tableKey: K,
  cached: WorkspaceTableRowTypes[K][]
): WorkspaceTableRowTypes[K][] {
  const live = useWorkspaceTable(workspaceId, tableKey)
  return useBatchedValue(live ?? cached, workspaceId)
}

type ArrayTableKey = "streams" | "memberships" | "readStates"

function useTableSelect<K extends ArrayTableKey, T>(
  workspaceId: string | undefined,
  tableKey: K,
  select: (rows: WorkspaceTableRowTypes[K][]) => T
): T {
  const held = useRef<{ rows: unknown; select: unknown; value: T } | null>(null)
  const subscribe = useCallback(
    (listener: () => void) => (workspaceId ? subscribeWorkspaceTable(workspaceId, tableKey, listener) : () => {}),
    [workspaceId, tableKey]
  )
  const getResolved = useCallback(
    () => !!workspaceId && getWorkspaceTableSnapshot(workspaceId, tableKey) !== undefined,
    [workspaceId, tableKey]
  )
  const getSnapshot = useCallback(() => {
    const live = workspaceId ? getWorkspaceTableSnapshot(workspaceId, tableKey) : undefined
    const cached = workspaceId
      ? (cache[tableKey].get(workspaceId) as WorkspaceTableRowTypes[K][] | undefined)
      : undefined
    const rows = live ?? cached ?? (EMPTY_ROWS as WorkspaceTableRowTypes[K][])
    const last = held.current
    if (last && last.rows === rows && last.select === select) return last.value
    const value = replaceEqualDeep(last?.value, select(rows)) as T
    held.current = { rows, select, value }
    return value
  }, [workspaceId, tableKey, select])
  const resolved = useSyncExternalStore(subscribe, getResolved, getResolved)
  useWorkspaceCacheSignal(workspaceId, !resolved)
  return useBatchedValue(useSyncExternalStore(subscribe, getSnapshot, getSnapshot), workspaceId)
}

const UNRESOLVED = Symbol("unresolved")
const NO_ROW = Symbol("no-row")

function useSingletonStoreHook<K extends WorkspaceTableKey, T = WorkspaceTableRowTypes[K]>(
  workspaceId: string | undefined,
  tableKey: K,
  cached: WorkspaceTableRowTypes[K] | undefined,
  pick?: (row: WorkspaceTableRowTypes[K]) => T
): T | undefined {
  const pickedRef = useRef<T | undefined>(undefined)
  const view = useCallback(
    (row: WorkspaceTableRowTypes[K]): T => {
      if (!pick) return row as T
      pickedRef.current = replaceEqualDeep(pickedRef.current, pick(row))
      return pickedRef.current as T
    },
    [pick]
  )
  const subscribe = useCallback(
    (listener: () => void) => (workspaceId ? subscribeWorkspaceTable(workspaceId, tableKey, listener) : () => {}),
    [workspaceId, tableKey]
  )
  const getSnapshot = useCallback(() => {
    const rows = workspaceId ? getWorkspaceTableSnapshot(workspaceId, tableKey) : undefined
    if (!rows) return UNRESOLVED
    return rows[0] ? view(rows[0]) : NO_ROW
  }, [workspaceId, tableKey, view])
  const live = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  useWorkspaceCacheSignal(workspaceId, live === UNRESOLVED)
  let resolved: T | undefined
  if (live === UNRESOLVED || live === NO_ROW) resolved = cached ? view(cached) : undefined
  else resolved = live as T
  return useBatchedValue(resolved, workspaceId)
}

export function useWorkspaceFromStore(workspaceId: string | undefined): CachedWorkspace | undefined {
  const cached = workspaceId ? cache.workspaces.get(workspaceId) : undefined
  return useSingletonStoreHook(workspaceId, "workspace", cached)
}

export function useWorkspaceStreamsLoaded(workspaceId: string | undefined): boolean {
  return useWorkspaceTable(workspaceId, "streams") !== undefined
}

export function useWorkspaceUsers(workspaceId: string | undefined): CachedWorkspaceUser[] {
  const cached = workspaceId ? (cache.users.get(workspaceId) ?? EMPTY_ROWS) : EMPTY_ROWS
  return useArrayStoreHook(workspaceId, "users", cached)
}

export function isPickableUser(user: Pick<CachedWorkspaceUser, "originWorkspaceId" | "membershipEnded">): boolean {
  return !user.originWorkspaceId && !user.membershipEnded
}

export function useWorkspaceStreamsRaw(workspaceId: string | undefined): CachedStream[] {
  const cached = workspaceId ? (cache.streams.get(workspaceId) ?? EMPTY_ROWS) : EMPTY_ROWS
  return useArrayStoreHook(workspaceId, "streams", cached)
}

const nameOverlayMemo = new Map<string, { rows: CachedStream[]; version: number; result: CachedStream[] }>()

function sharedNameOverlay(workspaceId: string, streams: CachedStream[], version: number): CachedStream[] {
  const memo = nameOverlayMemo.get(workspaceId)
  if (memo && memo.rows === streams && memo.version === version) return memo.result
  const result = streamNameCache.applyDecryptedNameOverlay(workspaceId, streams)
  nameOverlayMemo.set(workspaceId, { rows: streams, version, result })
  return result
}

export function useWorkspaceStreams(workspaceId: string | undefined): CachedStream[] {
  const streams = useWorkspaceStreamsRaw(workspaceId)
  const version = useSyncExternalStore(
    streamNameCache.subscribeStreamNameCache,
    streamNameCache.getStreamNameCacheVersion,
    streamNameCache.getStreamNameCacheVersion
  )
  return useMemo(
    () => (workspaceId ? sharedNameOverlay(workspaceId, streams, version) : streams),
    [streams, workspaceId, version]
  )
}

export function useWorkspaceStream<
  T extends { id: string; displayName: string | null; e2eEnabled?: boolean; sealedNameCiphertext?: string | null },
>(workspaceId: string | undefined, streamId: string | undefined, pick: (row: CachedStream) => T): T | undefined {
  const row = useStreamFromStore(workspaceId, streamId, pick)
  const version = useSyncExternalStore(
    streamNameCache.subscribeStreamNameCache,
    streamNameCache.getStreamNameCacheVersion,
    streamNameCache.getStreamNameCacheVersion
  )
  return useMemo(
    () => (workspaceId && row ? streamNameCache.applyDecryptedNameOverlay(workspaceId, [row])[0] : row),
    [workspaceId, row, version]
  )
}

export function useWorkspaceStreamsSelect<T>(
  workspaceId: string | undefined,
  select: (streams: CachedStream[]) => T
): T {
  const version = useSyncExternalStore(
    streamNameCache.subscribeStreamNameCache,
    streamNameCache.getStreamNameCacheVersion,
    streamNameCache.getStreamNameCacheVersion
  )
  const selectOverlaid = useCallback(
    (rows: CachedStream[]) => select(workspaceId ? sharedNameOverlay(workspaceId, rows, version) : rows),
    [select, workspaceId, version]
  )
  return useTableSelect(workspaceId, "streams", selectOverlaid)
}

const streamIndexMemo = new WeakMap<CachedStream[], ReadonlyMap<string, CachedStream>>()

export function indexStreams(streams: CachedStream[]): ReadonlyMap<string, CachedStream> {
  const memo = streamIndexMemo.get(streams)
  if (memo) return memo
  const index = new Map(streams.map((stream) => [stream.id, stream]))
  streamIndexMemo.set(streams, index)
  return index
}

export function useWorkspaceStreamIndex(workspaceId: string | undefined): ReadonlyMap<string, CachedStream> {
  const streams = useWorkspaceStreamsRaw(workspaceId)
  return useMemo(() => indexStreams(streams), [streams])
}

export function useWorkspaceStreamMemberships(workspaceId: string | undefined): CachedStreamMembership[] {
  const cached = workspaceId ? (cache.memberships.get(workspaceId) ?? EMPTY_ROWS) : EMPTY_ROWS
  return useArrayStoreHook(workspaceId, "memberships", cached)
}

function withoutCachedAt<T extends { _cachedAt: number }>(row: T | undefined): Omit<T, "_cachedAt"> | undefined {
  if (!row) return undefined
  const { _cachedAt, ...rest } = row
  return rest
}

export function useWorkspaceStreamMembership(
  workspaceId: string | undefined,
  streamId: string,
  memberId: string | null
): Omit<CachedStreamMembership, "_cachedAt"> | undefined {
  const select = useCallback(
    (rows: CachedStreamMembership[]) =>
      memberId
        ? withoutCachedAt(rows.find((row) => row.streamId === streamId && row.memberId === memberId))
        : undefined,
    [streamId, memberId]
  )
  return useTableSelect(workspaceId, "memberships", select)
}

export function useWorkspaceStreamReadStates(workspaceId: string | undefined): CachedStreamReadState[] {
  const cached = workspaceId ? (cache.readStates.get(workspaceId) ?? EMPTY_ROWS) : EMPTY_ROWS
  return useArrayStoreHook(workspaceId, "readStates", cached)
}

export function useWorkspaceStreamReadState(
  workspaceId: string | undefined,
  streamId: string
): Pick<CachedStreamReadState, "lastReadEventId" | "lastReadSequence"> | undefined {
  const select = useCallback(
    (rows: CachedStreamReadState[]) => {
      const row = rows.find((r) => r.streamId === streamId)
      return row ? { lastReadEventId: row.lastReadEventId, lastReadSequence: row.lastReadSequence } : undefined
    },
    [streamId]
  )
  return useTableSelect(workspaceId, "readStates", select)
}

export function useWorkspaceDmPeers(workspaceId: string | undefined): CachedDmPeer[] {
  const cached = workspaceId ? (cache.dmPeers.get(workspaceId) ?? EMPTY_ROWS) : EMPTY_ROWS
  return useArrayStoreHook(workspaceId, "dmPeers", cached)
}

export function upsertWorkspacePersonaCache(workspaceId: string, persona: CachedPersona): void {
  const rows = cache.personas.get(workspaceId) ?? []
  const idx = rows.findIndex((p) => p.id === persona.id)
  cache.personas.set(workspaceId, idx >= 0 ? rows.map((p) => (p.id === persona.id ? persona : p)) : [...rows, persona])
  cacheVersion.set(workspaceId, (cacheVersion.get(workspaceId) ?? 0) + 1)
  publishWorkspaceCache(workspaceId)
  void getActiveDb().personas.put(persona)
}

export function useWorkspacePersonas(workspaceId: string | undefined): CachedPersona[] {
  const cached = workspaceId ? (cache.personas.get(workspaceId) ?? EMPTY_ROWS) : EMPTY_ROWS
  return useArrayStoreHook(workspaceId, "personas", cached)
}

export function useWorkspaceBots(workspaceId: string | undefined): CachedBot[] {
  const cached = workspaceId ? (cache.bots.get(workspaceId) ?? EMPTY_ROWS) : EMPTY_ROWS
  return useArrayStoreHook(workspaceId, "bots", cached)
}

export function useWorkspaceActorCopies(workspaceId: string | undefined): CachedActorCopy[] {
  const cached = workspaceId ? (cache.actorCopies.get(workspaceId) ?? EMPTY_ROWS) : EMPTY_ROWS
  return useArrayStoreHook(workspaceId, "actorCopies", cached)
}

export function useWorkspaceLabels(workspaceId: string | undefined): CachedLabel[] {
  const cached = workspaceId ? (cache.labels.get(workspaceId) ?? EMPTY_ROWS) : EMPTY_ROWS
  return useArrayStoreHook(workspaceId, "labels", cached)
}

export function useWorkspaceLabelAssignments(workspaceId: string | undefined): CachedLabelAssignment[] {
  const cached = workspaceId ? (cache.labelAssignments.get(workspaceId) ?? EMPTY_ROWS) : EMPTY_ROWS
  return useArrayStoreHook(workspaceId, "labelAssignments", cached)
}

export function useWorkspaceUnreadState(workspaceId: string | undefined): CachedUnreadState | undefined
export function useWorkspaceUnreadState<T>(
  workspaceId: string | undefined,
  pick: (state: CachedUnreadState) => T
): T | undefined
export function useWorkspaceUnreadState<T>(
  workspaceId: string | undefined,
  pick?: (state: CachedUnreadState) => T
): CachedUnreadState | T | undefined {
  const cached = workspaceId ? cache.unreadState.get(workspaceId) : undefined
  return useSingletonStoreHook<"unreadState", CachedUnreadState | T>(workspaceId, "unreadState", cached, pick)
}

export function getWorkspaceUnreadState(workspaceId: string): CachedUnreadState | undefined {
  return getWorkspaceTableSnapshot(workspaceId, "unreadState")?.[0] ?? cache.unreadState.get(workspaceId)
}

export function useWorkspaceUserPreferences(workspaceId: string | undefined): CachedUserPreferences | undefined {
  const cached = workspaceId ? cache.userPreferences.get(workspaceId) : undefined
  return useSingletonStoreHook(workspaceId, "userPreferences", cached)
}

export function useWorkspaceSidebarConfig(workspaceId: string | undefined): CachedSidebarConfig | undefined {
  const cached = workspaceId ? cache.sidebarConfig.get(workspaceId) : undefined
  return useSingletonStoreHook(workspaceId, "sidebarConfig", cached)
}

export function useWorkspaceMetadata(workspaceId: string | undefined): CachedWorkspaceMetadata | undefined {
  const cached = workspaceId ? cache.metadata.get(workspaceId) : undefined
  return useSingletonStoreHook(workspaceId, "metadata", cached)
}
