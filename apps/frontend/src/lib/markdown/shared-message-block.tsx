import { Share2 } from "@/components/icons"
import { useParams } from "react-router-dom"
import type { ContentRange } from "@threahq/types"
import { useSharedMessageSource } from "@/hooks/use-shared-message-source"
import { SharedMessageCardBody } from "@/components/shared-messages/card-body"
import { UnsharedReferencePrompt } from "@/components/shared-messages/unshared-reference-prompt"
import { useUnsharedReference } from "@/hooks/use-unshared-references"
import { buildConversationPanelPath } from "@/lib/stream-links"
import { useMarkdownBlockContext } from "./markdown-block-context"
import { cn } from "@/lib/utils"
import { surfaceVariants } from "@/components/ui/surface"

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

  const sourceHref = workspaceId ? sharedSourceHref(workspaceId, streamId, messageId, conversationId) : undefined

  const card = (
    <div
      className={cn(surfaceVariants({ kind: "sunken" }), "my-1 flex items-start gap-2 px-3 py-2 text-sm")}
      data-type="shared-message"
    >
      <Share2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <SharedMessageCardBody source={source} fallbackAuthor={authorName} sourceHref={sourceHref} linkHead />
      </div>
    </div>
  )

  if (!workspaceId || !unsharedFlavor || !carryingMessageId) return card

  return (
    <div>
      {card}
      <UnsharedReferencePrompt
        workspaceId={workspaceId}
        messageId={carryingMessageId}
        flavor={unsharedFlavor}
        className="mb-1"
      />
    </div>
  )
}

function sharedSourceHref(workspaceId: string, streamId: string, messageId: string, conversationId?: string): string {
  if (conversationId) return buildConversationPanelPath(workspaceId, conversationId, messageId)
  return `/w/${workspaceId}/s/${streamId}?m=${messageId}`
}
