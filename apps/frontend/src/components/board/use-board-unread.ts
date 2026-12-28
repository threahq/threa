import { useMemo } from "react"
import { DEFAULT_BOARD_LENS, matchesBoardLens, type BoardScopeStreamType } from "@threahq/types"
import { useUnreadStreams } from "@/components/board/use-unread-stream-count"
import { useBoardScopes } from "@/hooks/use-board-scopes"
import { matchesDrafts, matchesStreamScopes } from "@/hooks/use-stable-board-view"
import type { BoardFeedSelection } from "@/lib/board/filter-state"
import { useBoardMutedStreamIds } from "@/stores/board-exclusions-store"
import { useBoardPosts } from "@/stores/board-store"

export interface BoardUnread {
  total: number
  shown: number
  hiddenByFilters: number
}

export function useBoardUnread(workspaceId: string, selection: BoardFeedSelection): BoardUnread {
  const unread = useUnreadStreams(workspaceId)
  const muted = useBoardMutedStreamIds(workspaceId)
  const scopes = useBoardScopes(workspaceId, selection)
  const narrowsWithinStreams = scopes.lens !== DEFAULT_BOARD_LENS || scopes.drafts !== null
  const posts = useBoardPosts(workspaceId, { enabled: selection.unreadOnly && narrowsWithinStreams })

  return useMemo(() => {
    if (narrowsWithinStreams && !posts) return { total: unread.length, shown: unread.length, hiddenByFilters: 0 }
    const matching = (posts ?? []).filter(
      (post) => matchesBoardLens(post, scopes.lens) && matchesDrafts(post, scopes.drafts)
    )
    const matchingIn = new Set(matching.map((post) => post.rootStreamId ?? post.conversation.streamId))
    const unreadById = new Map(unread.map((stream) => [stream.id, stream]))
    const roots = unread.flatMap((stream) => {
      const root = unreadById.get(stream.rootStreamId ?? stream.id)
      return root && !muted.has(root.id) ? [root] : []
    })
    const shown = roots.filter((root) => {
      const inScope = matchesStreamScopes(
        {
          rootStreamId: root.id,
          rootStreamType: root.type as BoardScopeStreamType,
          conversation: { streamId: root.id },
        },
        scopes
      )
      return inScope && (!narrowsWithinStreams || matchingIn.has(root.id))
    })
    return { total: unread.length, shown: shown.length, hiddenByFilters: roots.length - shown.length }
  }, [posts, scopes, unread, muted, narrowsWithinStreams])
}
