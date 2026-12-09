import { MessageSquareReply } from "lucide-react"
import type { StreamContextRef } from "@threahq/types"
import { useCachedStreamContextBag } from "@/hooks/use-cached-stream-context-bag"
import { formatContextRefLabel } from "@/lib/context-bag/format-label"
import { buildContextRefSourceHref } from "@/lib/context-bag/source-link"
import { AttachmentPill } from "./attachment-pill"

interface MessageContextBadgeProps {
  workspaceId: string
  streamId: string
}

export function MessageContextBadge({ workspaceId, streamId }: MessageContextBadgeProps) {
  const data = useCachedStreamContextBag(workspaceId, streamId)
  const refs = data.refs
  if (refs.length === 0) return null

  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {refs.map((ref: StreamContextRef) => {
        const label = formatContextRefLabel({
          kind: ref.kind,
          slug: ref.source.slug,
          displayName: ref.source.displayName,
          streamType: ref.source.type,
          itemCount: ref.source.itemCount,
          fromMessageId: ref.fromMessageId,
          toMessageId: ref.toMessageId,
        })
        const href = buildContextRefSourceHref({
          workspaceId,
          sourceStreamId: ref.streamId,
          conversationId: ref.conversationId,
          originMessageId: ref.originMessageId,
        })
        const isConversation = ref.kind === "conversation"
        return (
          <AttachmentPill
            key={`${ref.kind}|${ref.streamId}|${ref.conversationId ?? ""}|${ref.fromMessageId ?? ""}|${ref.toMessageId ?? ""}`}
            icon={MessageSquareReply}
            label={label}
            labelMaxWidth="max-w-[220px]"
            href={href}
            tooltip={isConversation ? "Click to open the source conversation" : "Click to open the source thread"}
          />
        )
      })}
    </div>
  )
}
