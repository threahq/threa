import { useMemo } from "react"
import { DEFAULT_BOARD_LENS, matchesBoardLens, type BoardScopeStreamType } from "@threahq/types"
import { useUnreadRootStreams } from "@/components/board/use-unread-stream-count"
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
  const unread = useUnreadRootStreams(workspaceId)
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
    const onBoard = unread.filter((stream) => !muted.has(stream.id))
    const shown = onBoard.filter(
      ({ id, type }) =>
        matchesStreamScopes(
          { rootStreamId: id, rootStreamType: type as BoardScopeStreamType, conversation: { streamId: id } },
          scopes
        ) &&
        (!narrowsWithinStreams || matchingIn.has(id))
    )
    return { total: unread.length, shown: shown.length, hiddenByFilters: onBoard.length - shown.length }
  }, [posts, scopes, unread, muted, narrowsWithinStreams])
}
