import type { MouseEvent } from "react"
import type { AttachmentSearchItem } from "@/api/attachments"
import { requestBlockFocus } from "@/lib/docs/block-focus"

export interface AttachmentSource {
  kind: "message" | "doc"
  to: string
  onFollow?: (event: MouseEvent) => void
}

export function attachmentSource(workspaceId: string, item: AttachmentSearchItem): AttachmentSource | null {
  const { streamId, messageId, docBlockId } = item
  if (!streamId) return null
  if (messageId) return { kind: "message", to: `/w/${workspaceId}/s/${streamId}?m=${messageId}` }
  if (docBlockId) {
    return {
      kind: "doc",
      to: `/w/${workspaceId}/s/${streamId}`,
      onFollow: (event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        requestBlockFocus(streamId, docBlockId)
      },
    }
  }
  return null
}
