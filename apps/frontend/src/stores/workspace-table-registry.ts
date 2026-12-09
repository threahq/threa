import { liveQuery, type Subscription } from "dexie"
import { trackRead } from "./apply-window"
import { semanticEqual } from "@/sync/bootstrap-diff"
import * as perfCapture from "@/lib/perf/capture"
import { createDbScopedRegistry } from "@/lib/db-scoped-registry"
import {
  type CachedActorCopy,
  type CachedBot,
  type CachedDmPeer,
  type CachedLabel,
  type CachedLabelAssignment,
  type CachedPersona,
  type CachedSavedMessage,
  type CachedSidebarConfig,
  type CachedStream,
  type CachedStreamMembership,
  type CachedStreamReadState,
  type CachedUnreadState,
  type CachedUserPreferences,
  type CachedWorkspace,
  type CachedWorkspaceMetadata,
  type CachedWorkspaceUser,
  type ThreaDatabase,
} from "@/db"

export interface WorkspaceTableRowTypes {
  users: CachedWorkspaceUser
  streams: CachedStream
  memberships: CachedStreamMembership
  readStates: CachedStreamReadState
  dmPeers: CachedDmPeer
  personas: CachedPersona
  bots: CachedBot
  actorCopies: CachedActorCopy
  labels: CachedLabel
  labelAssignments: CachedLabelAssignment
  workspace: CachedWorkspace
  unreadState: CachedUnreadState
  userPreferences: CachedUserPreferences
  sidebarConfig: CachedSidebarConfig
  metadata: CachedWorkspaceMetadata
  savedMessages: CachedSavedMessage
}

export type WorkspaceTableKey = keyof WorkspaceTableRowTypes

interface IdentifiedRow {
  id: string
}

type TableQuery = (database: ThreaDatabase, workspaceId: string) => Promise<IdentifiedRow[]>

function oneRow<T extends IdentifiedRow>(row: T | undefined): T[] {
  return row ? [row] : []
}

const WORKSPACE_TABLE_QUERIES: Record<WorkspaceTableKey, TableQuery> = {
  users: (database, workspaceId) => database.workspaceUsers.where("workspaceId").equals(workspaceId).toArray(),
  streams: (database, workspaceId) => database.streams.where("workspaceId").equals(workspaceId).toArray(),
  memberships: (database, workspaceId) => database.streamMemberships.where("workspaceId").equals(workspaceId).toArray(),
  readStates: (database, workspaceId) => database.streamReadState.where("workspaceId").equals(workspaceId).toArray(),
  dmPeers: (database, workspaceId) => database.dmPeers.where("workspaceId").equals(workspaceId).toArray(),
  personas: (database, workspaceId) => database.personas.where("workspaceId").equals(workspaceId).toArray(),
  bots: (database, workspaceId) => database.bots.where("workspaceId").equals(workspaceId).toArray(),
  actorCopies: (database, workspaceId) => database.actorCopies.where("workspaceId").equals(workspaceId).toArray(),
  labels: (database, workspaceId) => database.labels.where("workspaceId").equals(workspaceId).toArray(),
  labelAssignments: (database, workspaceId) =>
    database.labelAssignments.where("workspaceId").equals(workspaceId).toArray(),
  workspace: async (database, workspaceId) => oneRow(await database.workspaces.get(workspaceId)),
  unreadState: async (database, workspaceId) => oneRow(await database.unreadState.get(workspaceId)),
  userPreferences: async (database, workspaceId) => oneRow(await database.userPreferences.get(workspaceId)),
  sidebarConfig: async (database, workspaceId) => oneRow(await database.sidebarConfigs.get(workspaceId)),
  metadata: async (database, workspaceId) => oneRow(await database.workspaceMetadata.get(workspaceId)),
  savedMessages: (database, workspaceId) => database.savedMessages.where("workspaceId").equals(workspaceId).toArray(),
}

interface WorkspaceTableEntry {
  workspaceId: string
  tableKey: WorkspaceTableKey
  rows: IdentifiedRow[] | undefined
  byId: Map<string, IdentifiedRow>
  resolved: boolean
  listeners: Set<() => void>
  keyListeners: Map<string, Set<() => void>>
  refCount: number
  subscription: Subscription
  teardown: ReturnType<typeof setTimeout> | null
}

const registry = createDbScopedRegistry<WorkspaceTableEntry>()

const TABLE_TEARDOWN_GRACE_MS = 5_000

let lastMarkedLiveEntries = -1

const COMPARE_ALL_KEYS: ReadonlySet<string> = new Set()

function entryKeyFor(workspaceId: string, tableKey: WorkspaceTableKey): string {
  return `${workspaceId}|${tableKey}`
}

function applyEmission(entry: WorkspaceTableEntry, incoming: IdentifiedRow[]): void {
  const previous = entry.rows
  const byId = new Map<string, IdentifiedRow>()
  const changedIds: string[] = []
  let changed = previous === undefined || previous.length !== incoming.length
  const next = incoming.map((row, index) => {
    const prior = entry.byId.get(row.id)
    if (prior && semanticEqual(prior, row, COMPARE_ALL_KEYS)) {
      byId.set(row.id, prior)
      if (previous?.[index] !== prior) changed = true
      return prior
    }
    byId.set(row.id, row)
    changedIds.push(row.id)
    changed = true
    return row
  })
  for (const id of entry.byId.keys()) {
    if (!byId.has(id)) {
      changedIds.push(id)
      changed = true
    }
  }

  const wasResolved = entry.resolved
  entry.byId = byId
  entry.resolved = true
  if (changed) entry.rows = next

  if (changed || !wasResolved) {
    for (const notify of entry.listeners) notify()
  }
  for (const id of changedIds) {
    const keyed = entry.keyListeners.get(id)
    if (!keyed) continue
    for (const notify of keyed) notify()
  }
}

function liveEntryCount(): number {
  let count = 0
  for (const entry of registry.all()) {
    if (!entry.teardown) count += 1
  }
  return count
}

function markLiveEntries(): void {
  const count = liveEntryCount()
  if (count === lastMarkedLiveEntries) return
  lastMarkedLiveEntries = count
  perfCapture.getPerfCapture().mark("store.tableSubscriptions", count)
}

interface HeldEntry {
  database: ThreaDatabase
  entry: WorkspaceTableEntry
  entryKey: string
}

function ensureEntry(workspaceId: string, tableKey: WorkspaceTableKey): HeldEntry {
  const entryKey = entryKeyFor(workspaceId, tableKey)
  const { database, entry, isNew } = registry.acquire(entryKey, () => ({
    workspaceId,
    tableKey,
    rows: undefined,
    byId: new Map(),
    resolved: false,
    listeners: new Set<() => void>(),
    keyListeners: new Map(),
    refCount: 0,
    subscription: { unsubscribe() {} } as Subscription,
    teardown: null,
  }))
  if (isNew) {
    entry.subscription = liveQuery(() =>
      trackRead(() => WORKSPACE_TABLE_QUERIES[tableKey](database, workspaceId))
    ).subscribe((rows) => {
      if (!registry.holds(database, entryKey, entry)) return
      applyEmission(entry, rows)
    })
    markLiveEntries()
  } else if (entry.teardown) {
    clearTimeout(entry.teardown)
    entry.teardown = null
    markLiveEntries()
  }
  return { database, entry, entryKey }
}

function releaseEntry({ database, entry, entryKey }: HeldEntry): void {
  if (entry.refCount > 0 || entry.listeners.size > 0 || entry.keyListeners.size > 0) return
  if (entry.teardown) return
  entry.teardown = setTimeout(() => {
    if (entry.refCount > 0 || entry.listeners.size > 0 || entry.keyListeners.size > 0) return
    entry.subscription.unsubscribe()
    registry.remove(database, entryKey, entry)
    markLiveEntries()
  }, TABLE_TEARDOWN_GRACE_MS)
  markLiveEntries()
}

export function subscribeWorkspaceTable(
  workspaceId: string,
  tableKey: WorkspaceTableKey,
  listener: () => void
): () => void {
  const held = ensureEntry(workspaceId, tableKey)
  const { entry } = held
  entry.listeners.add(listener)
  entry.refCount += 1

  let released = false
  return () => {
    if (released) return
    released = true
    entry.listeners.delete(listener)
    entry.refCount -= 1
    if (entry.refCount <= 0) releaseEntry(held)
  }
}

export function subscribeWorkspaceTableRow(
  workspaceId: string,
  tableKey: WorkspaceTableKey,
  rowId: string,
  listener: () => void
): () => void {
  const held = ensureEntry(workspaceId, tableKey)
  const { entry } = held
  let keyed = entry.keyListeners.get(rowId)
  if (!keyed) {
    keyed = new Set()
    entry.keyListeners.set(rowId, keyed)
  }
  keyed.add(listener)
  entry.refCount += 1

  let released = false
  return () => {
    if (released) return
    released = true
    const set = entry.keyListeners.get(rowId)
    if (set) {
      set.delete(listener)
      if (set.size === 0) entry.keyListeners.delete(rowId)
    }
    entry.refCount -= 1
    if (entry.refCount <= 0) releaseEntry(held)
  }
}

export function getWorkspaceTableSnapshot<K extends WorkspaceTableKey>(
  workspaceId: string,
  tableKey: K
): WorkspaceTableRowTypes[K][] | undefined {
  const entry = registry.peek(entryKeyFor(workspaceId, tableKey))
  return entry?.rows as WorkspaceTableRowTypes[K][] | undefined
}

export function getWorkspaceTableRow<K extends WorkspaceTableKey>(
  workspaceId: string,
  tableKey: K,
  rowId: string
): WorkspaceTableRowTypes[K] | undefined {
  const entry = registry.peek(entryKeyFor(workspaceId, tableKey))
  return entry?.byId.get(rowId) as WorkspaceTableRowTypes[K] | undefined
}

export function resetWorkspaceTableRegistry(): void {
  for (const entry of registry.all()) {
    if (entry.teardown) clearTimeout(entry.teardown)
    entry.subscription.unsubscribe()
  }
  registry.clear()
  lastMarkedLiveEntries = -1
}
