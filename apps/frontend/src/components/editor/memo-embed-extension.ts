import { MemoEmbedNode } from "@threahq/prosemirror/schema"
import { ReactNodeViewRenderer } from "@tiptap/react"
import { MemoEmbedView } from "./memo-embed-view"

export interface MemoEmbedAttrs {
  memoId: string
  title: string
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    memoEmbed: {
      insertMemoEmbed: (attrs: { memoId: string; title?: string }) => ReturnType
    }
  }
}

export const MemoEmbedExtension = MemoEmbedNode.extend({
  addCommands() {
    return {
      insertMemoEmbed:
        (attrs) =>
        ({ chain, state }) => {
          const { $from } = state.selection
          const currentMarks = state.storedMarks ?? $from.marks()
          const marks = currentMarks.map((mark) => ({ type: mark.type.name, attrs: mark.attrs }))
          return chain()
            .insertContent([
              { type: this.name, attrs: { memoId: attrs.memoId, title: attrs.title ?? "" }, marks },
              { type: "text", text: " ", marks },
            ])
            .run()
        },
    }
  },

  addNodeView() {
    return ReactNodeViewRenderer(MemoEmbedView)
  },
})
