import { useMemo } from "react"
import { conversationMessagesPrimed, useBoardBackfillPrimed } from "@/stores/conversation-messages-store"
import { useResolvedBoardRails } from "./use-board-card-messages"
import {
  collectBranchThreadStreamIds,
  useConversationGraph,
  useConversationGraphReady,
  useStreamStructuralIndex,
} from "./use-conversation-graph"
import { useBoardDraftsReady } from "./use-scope-draft-preview"
import type { BoardViewPost } from "./use-stable-board-view"

export function useBoardPostsReady(workspaceId: string, posts: readonly BoardViewPost[]): ReadonlySet<string> {
  const graph = useConversationGraph(workspaceId)
  const index = useStreamStructuralIndex(workspaceId)
  const cards = useMemo(
    () =>
      posts.map((post) => ({
        id: post.conversation.id,
        streamIds: [
          post.conversation.streamId,
          ...(post.streamIds ?? []),
          ...collectBranchThreadStreamIds({
            conversationId: post.conversation.id,
            memberMessageIds: post.conversation.messageIds,
            index,
            graph,
          }),
        ],
      })),
    [posts, index, graph]
  )
  const streamIds = useMemo(() => [...new Set(cards.flatMap((card) => card.streamIds))], [cards])
  const rails = useResolvedBoardRails(workspaceId, streamIds)
  const graphReady = useConversationGraphReady(workspaceId)
  const draftsReady = useBoardDraftsReady(workspaceId)
  const conversationIds = useMemo(() => cards.map((card) => card.id), [cards])
  const allPrimed = useBoardBackfillPrimed(workspaceId, conversationIds)
  return useMemo(() => {
    if (!graphReady || !draftsReady) return new Set<string>()
    return new Set(
      cards
        .filter(
          (card) =>
            (allPrimed || conversationMessagesPrimed(workspaceId, [card.id])) &&
            card.streamIds.every((id) => rails.has(id))
        )
        .map((card) => card.id)
    )
  }, [cards, rails, graphReady, draftsReady, allPrimed, workspaceId])
}
