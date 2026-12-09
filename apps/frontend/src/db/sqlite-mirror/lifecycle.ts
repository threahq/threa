import { ThreaDatabase } from "../database"
import { getPerfCapture } from "@/lib/perf/capture"
import { createBrowserMirror, type SqliteMirror } from "./client"
import { openInstalled } from "./import"
import {
  browserModeLock,
  isSqlitePrimary,
  markSqlitePrimary,
  mayBeSqlitePrimary,
  readRecordedMode,
  type ModeLock,
} from "./storage-mode"
import { reportStorageBoot, reportStorageFailure, setStorageContext } from "./storage-diagnostics"

type CreateMirror = (database: ThreaDatabase, primary: boolean) => SqliteMirror

interface StorageBoot {
  lock: ModeLock
  createMirror: CreateMirror
}

export function resumeSqliteMirror(database: ThreaDatabase, boot: StorageBoot | null = browserBoot(database)): void {
  database.sqliteBoot = boot ? bootStorage(database, boot) : refuseWithoutSqlite(database.name)
}

async function refuseWithoutSqlite(name: string): Promise<void> {
  if (isSqlitePrimary(name)) throw new Error(`SQLite holds the primary copy of ${name}, but cannot run in this tab`)
  runOnIndexedDb()
}

function browserBoot(database: ThreaDatabase): StorageBoot | null {
  if (typeof navigator === "undefined" || !navigator.locks || !navigator.storage?.getDirectory) return null
  if (typeof Worker === "undefined") return null
  return { lock: browserModeLock(database.name), createMirror: createBrowserMirror }
}

function runOnIndexedDb(): void {
  setStorageContext("off")
  reportStorageBoot(null)
}

async function bootStorage(database: ThreaDatabase, boot: StorageBoot): Promise<void> {
  const { name } = database
  const exclusive = isSqlitePrimary(name) ? null : await boot.lock.exclusive()
  if (!exclusive) await boot.lock.shared()
  const primary = isSqlitePrimary(name) || (await recordedReadWrite(name))
  const importing = exclusive !== null && primary === false
  const release = () => {
    if (!exclusive) return
    exclusive()
    void boot.lock.shared()
  }
  if (!primary && !importing) {
    release()
    return runOnIndexedDb()
  }
  if (importing && !(await upgradeInstalled(name))) {
    release()
    return runOnIndexedDb()
  }
  let mirror: SqliteMirror
  try {
    mirror = boot.createMirror(database, primary === true)
  } catch (error) {
    release()
    getPerfCapture().count("sqlite.mirrorFailure")
    if (primary)
      throw new Error(`SQLite holds the primary copy of ${name}, but cannot run in this tab`, { cause: error })
    console.error("SQLite storage could not start; this session runs on IndexedDB", error)
    return runOnIndexedDb()
  }
  setStorageContext("read-write")
  database.sqliteMirror = mirror
  mirror.start()
  await mirror.beforeIdbOpen()
  release()
  if (!mirror.readWrite && importing) runOnIndexedDb()
}

async function upgradeInstalled(name: string): Promise<boolean> {
  const installed = new ThreaDatabase(name)
  try {
    const existing = await openInstalled(name)
    if (!existing) return true
    existing.close()
    await installed.open()
    return true
  } catch (error) {
    reportStorageFailure("import_failed")
    console.error(`IndexedDB ${name} could not be upgraded for the import; this session runs on IndexedDB`, error)
    return false
  } finally {
    installed.close()
  }
}

async function recordedReadWrite(name: string): Promise<boolean | null> {
  try {
    if ((await readRecordedMode(name)) !== "read-write") return false
    markSqlitePrimary(name)
    return true
  } catch (error) {
    reportStorageFailure("mode_unreadable")
    if (mayBeSqlitePrimary(name)) {
      console.error(
        `Cannot read ${name}'s recorded mode; an earlier build may have made SQLite primary, so this session runs on it`,
        error
      )
      return true
    }
    console.error(`Cannot tell whether SQLite holds ${name}; this session runs on IndexedDB`, error)
    return null
  }
}
