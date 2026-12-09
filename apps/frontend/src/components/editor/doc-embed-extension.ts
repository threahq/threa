import { DocEmbedNode } from "@threahq/prosemirror/schema"
import { ReactNodeViewRenderer } from "@tiptap/react"
import { DocEmbedView } from "./doc-embed-view"

export interface DocEmbedAttrs {
  docId: string
  blockId: string | null
  title: string
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    docEmbed: {
      insertDocEmbed: (attrs: { docId: string; blockId?: string | null; title?: string }) => ReturnType
    }
  }
}

export const DocEmbedExtension = DocEmbedNode.extend({
  addCommands() {
    return {
      insertDocEmbed:
        (attrs) =>
        ({ chain, state }) => {
          const { $from } = state.selection
          const marks = (state.storedMarks ?? $from.marks()).map((mark) => ({
            type: mark.type.name,
            attrs: mark.attrs,
          }))
          return chain()
            .insertContent([
              {
                type: this.name,
                attrs: { docId: attrs.docId, blockId: attrs.blockId ?? null, title: attrs.title ?? "" },
                marks,
              },
              { type: "text", text: " ", marks },
            ])
            .run()
        },
    }
  },

  addNodeView() {
    return ReactNodeViewRenderer(DocEmbedView)
  },
})
