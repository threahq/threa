import Dexie from "dexie"
import { useObservable, type InteropableObservable } from "dexie-react-hooks"
import type { StreamEvent } from "@threahq/types"
import { db, type CachedEvent } from "@/db"

const NO_TOMBSTONE: InteropableObservable<undefined> = {
  getValue: () => undefined,
  subscribe(onNext) {
    onNext(undefined)
    return () => {}
  },
}

export function useMovedTombstone(workspaceId: string, moveTombstoneId: string | undefined): StreamEvent | undefined {
  return useObservable<StreamEvent | undefined>(
    () =>
      moveTombstoneId
        ? Dexie.liveQuery(async () => {
            const cached: CachedEvent | undefined = await db.events.get([workspaceId, moveTombstoneId])
            return cached as StreamEvent | undefined
          })
        : NO_TOMBSTONE,
    [workspaceId, moveTombstoneId]
  )
}
