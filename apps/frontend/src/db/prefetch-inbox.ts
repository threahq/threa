import type { StreamEvent } from "@threahq/types"
import type { SlotCarrier } from "@/lib/slots"
import { transactionDone } from "./sqlite-mirror/idb-reads"

export type PrefetchPayload =
  | {
      kind: "streamBootstrap"
      workspaceId: string
      streamId: string
      fetchedAt: number
      bootstrap: SlotCarrier & { events: StreamEvent[]; stream?: { id: string } | null; syncMode?: string }
    }
  | {
      kind: "eventsAround"
      workspaceId: string
      streamId: string
      fetchedAt: number
      around: SlotCarrier & { events: StreamEvent[] }
    }

const INBOX_DATABASE = "threa-sw-inbox"
const ENTRIES_STORE = "entries"
const BY_DATABASE_INDEX = "dbName"

export const PREFETCH_INBOX_MAX_ENTRIES = 40

export const PREFETCH_INBOX_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000

interface InboxRow {
  dbName: string
  payload: PrefetchPayload
}

export interface InboxEntry {
  key: number
  payload: PrefetchPayload
}

export function prefetchInboxLockName(dbName: string): string {
  return `${INBOX_DATABASE}:${dbName}`
}

function openInbox(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(INBOX_DATABASE, 1)
    request.onupgradeneeded = () =>
      request.result.createObjectStore(ENTRIES_STORE, { autoIncrement: true }).createIndex(BY_DATABASE_INDEX, "dbName")
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function withInbox<T>(mode: IDBTransactionMode, run: (entries: IDBObjectStore) => () => T): Promise<T> {
  const inbox = await openInbox()
  try {
    const tx = inbox.transaction(ENTRIES_STORE, mode, { durability: "strict" })
    const result = run(tx.objectStore(ENTRIES_STORE))
    await transactionDone(tx)
    return result()
  } finally {
    inbox.close()
  }
}

const nothing = () => undefined

export function appendPrefetch(dbName: string, payload: PrefetchPayload): Promise<void> {
  return withInbox("readwrite", (entries) => {
    const kept: IDBValidKey[] = []
    const queued = entries.index(BY_DATABASE_INDEX).openCursor(dbName)
    queued.onsuccess = () => {
      const cursor = queued.result
      if (cursor) {
        const { kind, streamId } = (cursor.value as InboxRow).payload
        if (kind === payload.kind && streamId === payload.streamId) cursor.delete()
        else kept.push(cursor.primaryKey)
        cursor.continue()
        return
      }
      for (const key of kept.slice(0, Math.max(0, kept.length - PREFETCH_INBOX_MAX_ENTRIES + 1))) entries.delete(key)
      entries.add({ dbName, payload } satisfies InboxRow)
    }
    return nothing
  })
}

export function queuedPrefetches(dbName: string): Promise<InboxEntry[]> {
  return withInbox("readonly", (entries) => {
    const index = entries.index(BY_DATABASE_INDEX)
    const keys = index.getAllKeys(dbName)
    const rows = index.getAll(dbName)
    return () => (rows.result as InboxRow[]).map((row, i) => ({ key: keys.result[i] as number, payload: row.payload }))
  })
}

export function deletePrefetches(keys: readonly number[]): Promise<void> {
  if (keys.length === 0) return Promise.resolve()
  return withInbox("readwrite", (entries) => {
    for (const key of keys) entries.delete(key)
    return nothing
  })
}

export function discardPrefetches(dbName: string): Promise<void> {
  return withInbox("readwrite", (entries) => {
    const queued = entries.index(BY_DATABASE_INDEX).openKeyCursor(dbName)
    queued.onsuccess = () => {
      const cursor = queued.result
      if (!cursor) return
      entries.delete(cursor.primaryKey)
      cursor.continue()
    }
    return nothing
  })
}
