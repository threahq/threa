import { db } from "@/db"

const PERSIST_DEBOUNCE_MS = 1_000

export function syncLogCursorKey(workspaceId: string): string {
  return `${workspaceId}:sync-log`
}

function parseSyncId(value: string, context: string): bigint | null {
  try {
    return BigInt(value)
  } catch {
    console.warn(`Sync: ignoring malformed sync id (${context})`, { value })
    return null
  }
}

export class SyncLogCursor {
  private readonly key: string
  private value: bigint | null = null
  private loadPromise: Promise<void> | null = null
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(
    workspaceId: string,
    private readonly debounceMs: number = PERSIST_DEBOUNCE_MS
  ) {
    this.key = syncLogCursorKey(workspaceId)
  }

  load(): Promise<void> {
    this.loadPromise ??= (async () => {
      const row = await db.syncCursors.get(this.key)
      if (row) {
        const persisted = parseSyncId(row.cursor, "load")
        if (persisted !== null && (this.value === null || persisted > this.value)) {
          this.value = persisted
        }
      }
    })()
    return this.loadPromise
  }

  get(): string | null {
    return this.value?.toString() ?? null
  }

  advance(syncId: string): void {
    if (this.disposed) return
    const candidate = parseSyncId(syncId, "advance")
    if (candidate === null) return
    if (this.value !== null && candidate <= this.value) return
    this.value = candidate
    this.persistTimer ??= setTimeout(() => {
      this.persistTimer = null
      void this.persist()
    }, this.debounceMs)
  }

  async flush(): Promise<void> {
    if (this.disposed) return
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    await this.persist()
  }

  dispose(): void {
    this.disposed = true
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
  }

  private async persist(): Promise<void> {
    if (this.disposed || this.value === null) return
    const value = this.value
    await db.transaction("rw", db.syncCursors, async () => {
      const existing = await db.syncCursors.get(this.key)
      if (existing && BigInt(existing.cursor) >= value) return
      await db.syncCursors.put({ key: this.key, cursor: value.toString(), updatedAt: Date.now() })
    })
  }
}
