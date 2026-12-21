import { useEffect } from "react"
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react"
import { X, Share2 } from "@/components/icons"
import { useParams } from "react-router-dom"
import { cn } from "@/lib/utils"
import { useSharedMessageSource } from "@/hooks/use-shared-message-source"
import { SharedMessageCardBody } from "@/components/shared-messages/card-body"
import type { SharedMessageAttrs } from "./shared-message-extension"
import { useReferenceExposed } from "./reference-audience-context"
import { AUDIENCE_TONE } from "./reference-audience-tone"
import { stampNodeAttrs } from "./stamp-node-attrs"
import { surfaceVariants } from "@/components/ui/surface"

export function SharedMessageView({ node, deleteNode, selected, editor, getPos }: NodeViewProps) {
  const attrs = node.attrs as SharedMessageAttrs
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const source = useSharedMessageSource({
    workspaceId,
    messageId: attrs.messageId,
    streamId: attrs.streamId,
    version: attrs.version ?? null,
    range: attrs.range ?? null,
  })
  const resolved = source.status === "resolved" ? source : null
  const resolvedName = resolved?.authorName
  const resolvedId = resolved?.authorId
  const resolvedType = resolved?.actorType
  useEffect(() => {
    if (!resolvedName || !resolvedId || !resolvedType || attrs.authorName) return
    stampNodeAttrs({ editor, getPos }, "sharedMessage", {
      authorName: resolvedName,
      authorId: resolvedId,
      actorType: resolvedType,
    })
  }, [resolvedName, resolvedId, resolvedType, attrs.authorName, editor, getPos])

  const exposed = useReferenceExposed(attrs.streamId)
  const tone = AUDIENCE_TONE.reveal
  const Icon = exposed ? tone.icon : Share2

  return (
    <NodeViewWrapper
      className={cn(
        surfaceVariants({ kind: "raised" }),
        "my-1 flex items-start gap-2 px-3 py-2 text-sm select-none",
        "group/shared-message reveal-host",
        exposed && tone.surface,
        selected && "ring-2 ring-primary/30"
      )}
      data-type="shared-message"
    >
      <Icon
        className={cn("mt-0.5 h-4 w-4 shrink-0", exposed ? tone.text : "text-muted-foreground")}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <SharedMessageCardBody
          source={source}
          fallbackAuthor={attrs.authorName ?? ""}
          sourceHref={workspaceId ? `/w/${workspaceId}/s/${attrs.streamId}?m=${attrs.messageId}` : undefined}
        />
      </div>
      <button
        type="button"
        onClick={deleteNode}
        className={cn(
          "reveal-actions shrink-0 rounded-inline p-1 text-muted-foreground hover:text-foreground",
          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/40"
        )}
        aria-label="Remove shared message"
      >
        <X className="h-4 w-4" />
      </button>
    </NodeViewWrapper>
  )
}
