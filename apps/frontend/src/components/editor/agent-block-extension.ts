import { AgentBlockNode } from "@threahq/prosemirror/schema"
import { ReactNodeViewRenderer } from "@tiptap/react"
import { AgentBlockView } from "./agent-block-view"

export interface AgentBlockAttrs {
  authorId: string
  authorName: string
}

export const AgentBlockExtension = AgentBlockNode.extend({
  addNodeView() {
    return ReactNodeViewRenderer(AgentBlockView)
  },
})
