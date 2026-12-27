export type DecryptStatus = "pending" | "decrypted" | "failed"

interface BaseEntry {
  status: DecryptStatus
  value: unknown
}

export interface DecryptedCache<E extends BaseEntry> {
  peek(key: string): E | undefined
  request(key: string, run: () => Promise<E>): Promise<E>
  prime(key: string, entry: E): void
  replace(key: string, entry: E): void
  subscribe(key: string | null, listener: () => void): () => void
  subscribeMany(keys: readonly string[], listener: () => void): () => void
  getVersion(): number
  clear(): void
}

export interface CreateDecryptedCacheOptions<E extends BaseEntry> {
  subscription: "global" | "per-key"
  lru?: number
  retryFailed?: boolean
  pending: () => E
  skipPrime?: (existing: E | undefined, next: E) => boolean
}

const lockClearRegistry = new Set<() => void>()

export function registerDecryptedCache(clear: () => void): void {
  lockClearRegistry.add(clear)
}

export function clearAllDecrypted(): void {
  const errors: unknown[] = []
  for (const clear of lockClearRegistry) {
    try {
      clear()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, "One or more decrypted caches failed to clear")
  }
}

export function createDecryptedCache<E extends BaseEntry>(options: CreateDecryptedCacheOptions<E>): DecryptedCache<E> {
  const { subscription, lru, retryFailed = false, pending, skipPrime } = options

  const entries = new Map<string, E>()
  const inflight = new Map<string, Promise<E>>()
  const globalListeners = new Set<() => void>()
  const keyListeners = subscription === "per-key" ? new Map<string, Set<() => void>>() : null

  let version = 0
  let generation = 0

  function emit(key: string): void {
    version++
    for (const listener of globalListeners) listener()
    if (!keyListeners) return
    const set = keyListeners.get(key)
    if (!set) return
    for (const listener of set) listener()
  }

  function touch(key: string, entry: E): void {
    entries.delete(key)
    entries.set(key, entry)
    if (lru !== undefined && entries.size > lru) {
      const oldest = entries.keys().next().value
      if (oldest !== undefined) entries.delete(oldest)
    }
  }

  function peek(key: string): E | undefined {
    return entries.get(key)
  }

  function request(key: string, run: () => Promise<E>): Promise<E> {
    const existing = entries.get(key)
    if (existing) {
      if (existing.status === "decrypted") return Promise.resolve(existing)
      if (existing.status === "failed" && !retryFailed) return Promise.resolve(existing)
    }
    const current = inflight.get(key)
    if (current) return current

    touch(key, pending())
    const startGeneration = generation
    const holder: { promise?: Promise<E> } = {}
    holder.promise = (async (): Promise<E> => {
      try {
        const entry = await run()
        if (startGeneration !== generation) return entry
        if (inflight.get(key) !== holder.promise) return entry
        touch(key, entry)
        inflight.delete(key)
        emit(key)
        return entry
      } catch (error) {
        if (startGeneration === generation && inflight.get(key) === holder.promise) {
          inflight.delete(key)
          entries.delete(key)
          emit(key)
        }
        throw error
      }
    })()
    inflight.set(key, holder.promise)
    return holder.promise
  }

  function prime(key: string, entry: E): void {
    if (skipPrime?.(entries.get(key), entry)) return
    replace(key, entry)
  }

  function replace(key: string, entry: E): void {
    touch(key, entry)
    inflight.delete(key)
    emit(key)
  }

  function subscribe(key: string | null, listener: () => void): () => void {
    if (key === null || !keyListeners) {
      globalListeners.add(listener)
      return () => {
        globalListeners.delete(listener)
      }
    }
    let set = keyListeners.get(key)
    if (!set) {
      set = new Set()
      keyListeners.set(key, set)
    }
    set.add(listener)
    return () => {
      const current = keyListeners.get(key)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) keyListeners.delete(key)
    }
  }

  function subscribeMany(keys: readonly string[], listener: () => void): () => void {
    let scheduled = false
    let active = true
    const flush = () => {
      scheduled = false
      if (active) listener()
    }
    const schedule = () => {
      if (scheduled) return
      scheduled = true
      queueMicrotask(flush)
    }
    const unsubscribes = Array.from(new Set(keys), (key) => subscribe(key, schedule))
    return () => {
      active = false
      for (const unsubscribe of unsubscribes) unsubscribe()
    }
  }

  function getVersion(): number {
    return version
  }

  function clear(): void {
    generation++
    const keys = keyListeners ? Array.from(entries.keys()) : null
    entries.clear()
    inflight.clear()
    if (keys) {
      for (const key of keys) emit(key)
    } else {
      emit("")
    }
  }

  const api: DecryptedCache<E> = {
    peek,
    request,
    prime,
    replace,
    subscribe,
    subscribeMany,
    getVersion,
    clear,
  }
  registerDecryptedCache(clear)
  return api
}
