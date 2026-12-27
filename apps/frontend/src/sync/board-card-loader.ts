import type { QueryClient } from "@tanstack/react-query"
import { BOARD_SCOPE_STREAM_TYPES, type BoardPost } from "@threahq/types"
import { isPermanentApiError } from "@/api/client"
import { conversationsApi } from "@/api/conversations"
import { conversationKeys } from "@/hooks/use-conversations"
import { seedBoardPosts } from "@/stores/board-store"

const MAX_LOADING = 10
const MAX_TRIES = 3

export interface BoardCardLoader {
  heard: (conversationId: string, updatedAt: string) => void
  load: (conversationId: string, updatedAt: string) => void
}

const onBoard = ({ rootStreamType }: BoardPost) =>
  rootStreamType === undefined || (BOARD_SCOPE_STREAM_TYPES as readonly string[]).includes(rootStreamType)

export function createBoardCardLoader(
  workspaceId: string,
  queryClient: QueryClient,
  signal: AbortSignal
): BoardCardLoader {
  const lists = conversationKeys.workspaceLists(workspaceId)
  const newestHeard = new Map<string, string>()
  let listIsBehind = false

  const isBehind = ({ conversation }: BoardPost) => conversation.updatedAt < (newestHeard.get(conversation.id) ?? "")

  const fetchCard = async (conversationId: string): Promise<boolean> => {
    for (let tries = 0; tries < MAX_TRIES; tries++) {
      const post = await conversationsApi.getBoardPost(workspaceId, conversationId)
      if (signal.aborted || !onBoard(post)) return true
      if (!isBehind(post)) await seedBoardPosts(workspaceId, [post])
      if (!isBehind(post)) return true
    }
    return false
  }

  return {
    heard(conversationId, updatedAt) {
      const newest = newestHeard.get(conversationId)
      if (newest !== undefined && updatedAt > newest) newestHeard.set(conversationId, updatedAt)
    },
    load(conversationId, updatedAt) {
      if (signal.aborted || newestHeard.has(conversationId)) return
      if (queryClient.getQueryCache().findAll({ queryKey: lists, type: "active" }).length === 0) {
        queryClient.removeQueries({ queryKey: lists })
        return
      }
      if (newestHeard.size >= MAX_LOADING) {
        listIsBehind = true
        return
      }
      newestHeard.set(conversationId, updatedAt)
      void fetchCard(conversationId)
        .catch((error: unknown) => isPermanentApiError(error))
        .then((settled) => {
          newestHeard.delete(conversationId)
          if (!settled) listIsBehind = true
          if (!listIsBehind || newestHeard.size > 0 || signal.aborted) return
          listIsBehind = false
          void queryClient.invalidateQueries({ queryKey: lists })
        })
    },
  }
}
