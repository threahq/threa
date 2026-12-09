import { SharedMessageNode } from "@threahq/prosemirror/schema"
import { ReactNodeViewRenderer } from "@tiptap/react"
import type { ContentRange } from "@threahq/types"
import { SharedMessageView } from "./shared-message-view"

export interface SharedMessageAttrs {
  messageId: string
  streamId: string
  authorName: string
  authorId: string
  actorType: string
  conversationId?: string
  version: number | null
  range: ContentRange | null
}

export const SharedMessageExtension = SharedMessageNode.extend({
  addNodeView() {
    return ReactNodeViewRenderer(SharedMessageView)
  },
})
