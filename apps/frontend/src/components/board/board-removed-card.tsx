import { Link } from "react-router-dom"
import { BoardCard } from "@/components/board/board-card"
import { usePanel, createConversationPanelId } from "@/contexts"
import type { BoardViewPost, RemovedSuccessor } from "@/hooks/use-stable-board-view"
import { useConversationTitle } from "@/hooks/use-conversation-title"

interface BoardRemovedCardProps {
  workspaceId: string
  post: BoardViewPost
  contextLabel: string
  streamType: string | undefined
  dmPeerUserId?: string | null
  successor: RemovedSuccessor | null
  emptyLabel?: string
}

export function BoardRemovedCard({
  workspaceId,
  post,
  contextLabel,
  streamType,
  dmPeerUserId,
  successor,
  emptyLabel = "No longer on your board.",
}: BoardRemovedCardProps) {
  const { getPanelUrl } = usePanel()
  const successorTitle = useConversationTitle(workspaceId, successor ?? { streamId: "", topicSummary: null })

  return (
    <div className="relative">
      <BoardCard
        workspaceId={workspaceId}
        post={post}
        contextLabel={contextLabel}
        streamType={streamType}
        dmPeerUserId={dmPeerUserId}
        removed
      />
      <div className="absolute inset-0 flex items-start justify-center rounded-surface bg-background/60 text-xs text-muted-foreground">
        <div className="sticky top-2 py-2">
          {successor ? (
            <span>
              Merged into{" "}
              <Link
                to={getPanelUrl(createConversationPanelId(successor.conversationId))}
                className="font-medium text-foreground underline-offset-2 hover:underline"
              >
                {successorTitle ?? "another conversation"}
              </Link>
            </span>
          ) : (
            <span>{emptyLabel}</span>
          )}
        </div>
      </div>
    </div>
  )
}
