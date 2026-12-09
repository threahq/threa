import { useMemo } from "react"
import Dexie from "dexie"
import { useLiveQuery } from "dexie-react-hooks"
import { BOARD_LENSES, matchesBoardLens, type BoardLens } from "@threahq/types"
import { db, type CachedBoardPost } from "@/db"

export interface BoardStreamStats {
  topics: number
}

export interface BoardSidebarStats {
  byStream: Map<string, BoardStreamStats>
  lensTotals: Record<BoardLens, number>
}

export const ZERO_BOARD_STREAM_STATS: BoardStreamStats = { topics: 0 }

export function aggregateBoardSidebarStats(
  posts: CachedBoardPost[],
  sealedStreamIds: ReadonlySet<string> = new Set()
): BoardSidebarStats {
  const byStream = new Map<string, BoardStreamStats>()
  const lensTotals = Object.fromEntries(BOARD_LENSES.map((lens) => [lens, 0])) as Record<BoardLens, number>
  for (const post of posts) {
    if (post.conversation.messageIds.length === 0) continue
    if (post.rootArchived === true) continue
    const rootId = post.rootStreamId ?? post.conversation.streamId
    if (sealedStreamIds.has(rootId) || sealedStreamIds.has(post.conversation.streamId)) continue
    let entry = byStream.get(rootId)
    if (!entry) {
      entry = { topics: 0 }
      byStream.set(rootId, entry)
    }
    entry.topics += 1
    for (const lens of BOARD_LENSES) if (matchesBoardLens(post, lens)) lensTotals[lens] += 1
  }
  return { byStream, lensTotals }
}

export function useBoardSidebarStats(
  workspaceId: string,
  enabled: boolean,
  sealedStreamIds: ReadonlySet<string>
): BoardSidebarStats | null {
  const posts = useLiveQuery(async () => {
    if (!enabled) return undefined
    return db.conversations
      .where("[workspaceId+_lastActivityMs]")
      .between([workspaceId, Dexie.minKey], [workspaceId, Dexie.maxKey])
      .toArray()
  }, [enabled, workspaceId])
  return useMemo(() => (posts ? aggregateBoardSidebarStats(posts, sealedStreamIds) : null), [posts, sealedStreamIds])
}
