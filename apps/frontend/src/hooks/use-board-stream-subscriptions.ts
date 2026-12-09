import { useEffect, useMemo } from "react"
import { useSyncEngine } from "@/sync/sync-engine"
import type { BoardViewPost } from "./use-stable-board-view"

export function useBoardStreamSubscriptions(posts: BoardViewPost[]): void {
  const syncEngine = useSyncEngine()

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
    syncEngine.setBoardStreamIds(streamIds)
  }, [syncEngine, streamIds])

  useEffect(() => {
    return () => syncEngine.setBoardStreamIds([])
  }, [syncEngine])
}
