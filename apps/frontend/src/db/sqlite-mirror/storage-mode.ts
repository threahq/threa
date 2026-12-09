import { transactionDone } from "./idb-reads"

export type SqliteStorageMode = "off" | "shadow" | "read-only" | "read-write"

const MODE_DATABASE = "threa-sqlite-mode"
const MODE_STORE = "mode"
const PRIMARY_PREFIX = "threa:sqlitePrimary:"
const FLAG_BUILD_PRIMARY_PREFIX = "threa:sqliteMayBeReadWrite:"
const REQUESTED_PREFIX = "threa:sqliteStorage:"

function openModes(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(MODE_DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(MODE_STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function readRecordedMode(idbName: string): Promise<SqliteStorageMode> {
  const modes = await openModes()
  try {
    const tx = modes.transaction(MODE_STORE)
    const read = tx.objectStore(MODE_STORE).get(idbName)
    await transactionDone(tx)
    const mode: unknown = read.result
    return mode === "shadow" || mode === "read-only" || mode === "read-write" ? mode : "off"
  } finally {
    modes.close()
  }
}

export function isSqlitePrimary(idbName: string): boolean {
  return localStorage.getItem(`${PRIMARY_PREFIX}${idbName}`) !== null
}

export function mayBeSqlitePrimary(idbName: string): boolean {
  return localStorage.getItem(`${FLAG_BUILD_PRIMARY_PREFIX}${idbName}`) !== null
}

export function markSqlitePrimary(idbName: string): void {
  try {
    localStorage.setItem(`${PRIMARY_PREFIX}${idbName}`, "1")
    localStorage.setItem(`${FLAG_BUILD_PRIMARY_PREFIX}${idbName}`, "1")
    localStorage.setItem(`${REQUESTED_PREFIX}${idbName}`, "read-write")
  } catch (error) {
    console.error(`Could not mark SQLite as the primary copy of ${idbName}`, error)
  }
}

export async function recordReadWrite(idbName: string): Promise<void> {
  const modes = await openModes()
  try {
    const tx = modes.transaction(MODE_STORE, "readwrite", { durability: "strict" })
    tx.objectStore(MODE_STORE).put("read-write", idbName)
    await transactionDone(tx)
  } finally {
    modes.close()
  }
  markSqlitePrimary(idbName)
}

export interface ModeLock {
  exclusive(): Promise<(() => void) | null>
  shared(): Promise<void>
}

export function browserModeLock(idbName: string): ModeLock {
  const name = `threa-sqlite-mode:${idbName}`
  return {
    exclusive: () =>
      new Promise((resolve) => {
        navigator.locks
          .request(name, { ifAvailable: true }, (lock) => {
            if (!lock) return resolve(null)
            return new Promise<void>((release) => resolve(release))
          })
          .catch(() => resolve(null))
      }),
    shared: () =>
      new Promise((resolve) => {
        void navigator.locks.request(name, { mode: "shared" }, () => {
          resolve()
          return new Promise<never>(() => {})
        })
      }),
  }
}

export interface StorageUpgradeProgress {
  copied: number
  total: number | null
}

let upgrade: StorageUpgradeProgress | null = null
const upgradeListeners = new Set<() => void>()

export function storageUpgrade(): StorageUpgradeProgress | null {
  return upgrade
}

export function reportStorageUpgrade(progress: StorageUpgradeProgress | null): void {
  upgrade = progress
  for (const listener of upgradeListeners) listener()
}

export function onStorageUpgrade(listener: () => void): () => void {
  upgradeListeners.add(listener)
  return () => upgradeListeners.delete(listener)
}

export function resetStorageUpgradeForTests(): void {
  upgrade = null
}
