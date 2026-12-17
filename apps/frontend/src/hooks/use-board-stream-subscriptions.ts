import { useEffect, useMemo, useState } from "react"
import { useSyncEngine, type SyncEngine } from "@/sync/sync-engine"
import type { BoardViewPost } from "./use-stable-board-view"

const declarationsByEngine = new WeakMap<SyncEngine, Map<object, string[]>>()

function declareBoardStreams(syncEngine: SyncEngine, owner: object, streamIds: string[] | null): void {
  let declarations = declarationsByEngine.get(syncEngine)
  if (!declarations) {
    declarations = new Map()
    declarationsByEngine.set(syncEngine, declarations)
  }
  if (streamIds === null) declarations.delete(owner)
  else declarations.set(owner, streamIds)
  const union = new Set<string>()
  for (const ids of declarations.values()) for (const id of ids) union.add(id)
  syncEngine.setBoardStreamIds([...union].sort())
}

export function useBoardStreamSubscriptions(posts: BoardViewPost[]): void {
  const syncEngine = useSyncEngine()
  const [owner] = useState(() => ({}))

  const streamSetKey = useMemo(() => {
    const seen = new Set<string>()
    const ids: string[] = []
    const add = (streamId: string) => {
      if (seen.has(streamId)) return
      seen.add(streamId)
      ids.push(streamId)
    }
    for (const post of posts) {
      add(post.conversation.streamId)
      for (const streamId of post.streamIds ?? []) add(streamId)
    }
    ids.sort()
    return ids.join(",")
  }, [posts])

  const streamIds = useMemo(() => (streamSetKey ? streamSetKey.split(",") : []), [streamSetKey])

  useEffect(() => {
    declareBoardStreams(syncEngine, owner, streamIds)
  }, [syncEngine, owner, streamIds])

  useEffect(() => {
    return () => declareBoardStreams(syncEngine, owner, null)
  }, [syncEngine, owner])
}
