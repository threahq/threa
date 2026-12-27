import { useMemo, useSyncExternalStore } from "react"
import { getCachedDecryption, subscribeToDecryptions, type DecryptCacheEntry } from "@/lib/crypto/decrypt-cache"

const ID_SEPARATOR = "\n"

export function useDecryptionsVersion(eventIds: readonly string[]): number {
  const idsKey = eventIds.join(ID_SEPARATOR)
  const store = useMemo(() => {
    const ids = idsKey ? idsKey.split(ID_SEPARATOR) : []
    const seen: (DecryptCacheEntry | undefined)[] = ids.map((id) => getCachedDecryption(id))
    let version = 0
    return {
      subscribe: (listener: () => void) => subscribeToDecryptions(ids, listener),
      getSnapshot: () => {
        let changed = false
        for (let i = 0; i < ids.length; i++) {
          const entry = getCachedDecryption(ids[i]!)
          if (entry === seen[i]) continue
          seen[i] = entry
          changed = true
        }
        if (changed) version++
        return version
      },
    }
  }, [idsKey])
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
