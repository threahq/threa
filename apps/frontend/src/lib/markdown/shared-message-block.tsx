import { Share2 } from "lucide-react"
import { Link, useParams } from "react-router-dom"
import type { ContentRange } from "@threahq/types"
import { cn } from "@/lib/utils"
import { useSharedMessageSource } from "@/hooks/use-shared-message-source"
import { SharedMessageCardBody } from "@/components/shared-messages/card-body"
import { UnsharedReferencePrompt } from "@/components/shared-messages/unshared-reference-prompt"
import { useUnsharedReference } from "@/hooks/use-unshared-references"
import { buildConversationPanelPath } from "@/lib/stream-links"
import { useMarkdownBlockContext } from "./markdown-block-context"

interface SharedMessagePointerBlockProps {
  streamId: string
  messageId: string
  authorName: string
  conversationId?: string
  version: number | null
  range: ContentRange | null
}

export function SharedMessagePointerBlock({
  streamId,
  messageId,
  authorName,
  conversationId,
  version,
  range,
}: SharedMessagePointerBlockProps) {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const source = useSharedMessageSource({ workspaceId, messageId, streamId, version, range })
  const carryingMessageId = useMarkdownBlockContext()?.messageId
  const unsharedFlavor = useUnsharedReference(workspaceId, carryingMessageId, messageId)

  const card = (
    <div
      className={cn(
        "my-1 flex items-start gap-2 rounded-md border border-border bg-card px-3 py-2 text-sm",
        "hover:bg-accent/30 transition-colors"
      )}
      data-type="shared-message"
    >
      <Share2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <SharedMessageCardBody source={source} fallbackAuthor={authorName} />
      </div>
    </div>
  )

  if (!workspaceId) return card

  const target = conversationId
    ? buildConversationPanelPath(workspaceId, conversationId, messageId)
    : `/w/${workspaceId}/s/${streamId}?m=${messageId}`

  const link = (
    <Link to={target} className="block no-underline">
      {card}
    </Link>
  )
  if (!unsharedFlavor || !carryingMessageId) return link

  return (
    <div>
      {link}
      <UnsharedReferencePrompt
        workspaceId={workspaceId}
        messageId={carryingMessageId}
        flavor={unsharedFlavor}
        className="mb-1"
      />
    </div>
  )
}
