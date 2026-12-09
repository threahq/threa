import sqlite3InitModule from "@sqlite.org/sqlite-wasm"
import { createMirrorHandler } from "./handler"
import { timeOpfsCalls } from "./opfs-timings"
import type { WorkerEnvelope, WorkerResponse } from "./protocol"
import { reuseVersionProbe } from "./version-probe"

const DATABASE_FILE = "/mirror.sqlite3"
const INSTALL_ATTEMPTS = 6
const FIRST_RETRY_MS = 100

const sqlite3Ready = sqlite3InitModule().then((sqlite3) => ({ sqlite3, wasmMs: Math.round(performance.now()) }))

function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, "0")
}

async function installPool(sqlite3: Awaited<typeof sqlite3Ready>["sqlite3"], idbName: string) {
  const name = `threa-mirror-${fnv1a(idbName)}`
  const options = {
    name,
    directory: `.${name}`,
    preserveOnInitFailure: true,
    forceReinitIfPreviouslyFailed: true,
  } satisfies { name: string; directory: string; preserveOnInitFailure: true; forceReinitIfPreviouslyFailed: true }
  const opfs = {
    storage: StorageManager.prototype,
    directory: FileSystemDirectoryHandle.prototype,
    file: FileSystemFileHandle.prototype,
    syncHandle: FileSystemSyncAccessHandle.prototype,
  }
  const { result, timings } = await timeOpfsCalls(opfs, () =>
    reuseVersionProbe(opfs.directory, name, async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          return { pool: await sqlite3.installOpfsSAHPoolVfs(options), attempts: attempt }
        } catch (error) {
          if (attempt === INSTALL_ATTEMPTS) throw error
          await new Promise((resolve) => setTimeout(resolve, FIRST_RETRY_MS * 2 ** (attempt - 1)))
        }
      }
    })
  )
  return { ...result, opfs: timings }
}

const handler = createMirrorHandler(async (idbName) => {
  const { sqlite3, wasmMs } = await sqlite3Ready
  const installStartedAt = performance.now()
  const { pool, opfs, attempts } = await installPool(sqlite3, idbName)
  const connectStartedAt = performance.now()
  const installMs = Math.round(connectStartedAt - installStartedAt)
  const db = new pool.OpfsSAHPoolDb(DATABASE_FILE)
  db.exec("PRAGMA locking_mode=EXCLUSIVE")
  const mode = db.selectValue("PRAGMA journal_mode=WAL")
  if (mode !== "wal") {
    db.close()
    throw new Error(`SQLite storage could not enter WAL mode: ${String(mode)}`)
  }
  db.exec("PRAGMA synchronous=NORMAL")
  return {
    db,
    close: () => db.close(),
    timings: {
      wasmMs,
      installMs,
      installAttempts: attempts,
      ...opfs,
      connectMs: Math.round(performance.now() - connectStartedAt),
    },
  }
})

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerEnvelope>) => void) | null
  postMessage(message: WorkerResponse): void
}

scope.onmessage = ({ data }) => {
  void handler
    .handle(data.request, () => scope.postMessage({ id: data.id, progress: true }))
    .then((reply) => scope.postMessage({ id: data.id, reply }))
}
