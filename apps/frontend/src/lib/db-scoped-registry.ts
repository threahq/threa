import { getActiveDb, type ThreaDatabase } from "@/db"

export interface AcquiredEntry<E> {
  database: ThreaDatabase
  entry: E
  isNew: boolean
}

export interface DbScopedRegistry<E> {
  acquire(key: string, create: () => E): AcquiredEntry<E>
  holds(database: ThreaDatabase, key: string, entry: E): boolean
  remove(database: ThreaDatabase, key: string, entry: E): void
  peek(key: string): E | undefined
  activeEntries(): [string, E][]
  all(): E[]
  size(): number
  clear(): void
}

export function createDbScopedRegistry<E>(): DbScopedRegistry<E> {
  const partitions = new Map<ThreaDatabase, Map<string, E>>()

  const partitionFor = (database: ThreaDatabase): Map<string, E> => {
    let partition = partitions.get(database)
    if (!partition) {
      partition = new Map<string, E>()
      partitions.set(database, partition)
    }
    return partition
  }

  return {
    acquire(key, create) {
      const database = getActiveDb()
      const partition = partitionFor(database)
      const existing = partition.get(key)
      if (existing) return { database, entry: existing, isNew: false }
      const entry = create()
      partition.set(key, entry)
      return { database, entry, isNew: true }
    },
    holds(database, key, entry) {
      return partitions.get(database)?.get(key) === entry
    },
    remove(database, key, entry) {
      const partition = partitions.get(database)
      if (!partition || partition.get(key) !== entry) return
      partition.delete(key)
      if (partition.size === 0) partitions.delete(database)
    },
    peek(key) {
      return partitions.get(getActiveDb())?.get(key)
    },
    activeEntries() {
      const partition = partitions.get(getActiveDb())
      return partition ? [...partition] : []
    },
    all() {
      const entries: E[] = []
      for (const partition of partitions.values()) entries.push(...partition.values())
      return entries
    },
    size() {
      let count = 0
      for (const partition of partitions.values()) count += partition.size
      return count
    },
    clear() {
      partitions.clear()
    },
  }
}
