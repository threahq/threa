import { GiphyEmbedNode } from "@threahq/prosemirror/schema"
import { ReactNodeViewRenderer } from "@tiptap/react"
import { GiphyEmbedView } from "./giphy-embed-view"

export interface GiphyEmbedAttrs {
  giphyUrl: string
  title: string
  width: number | null
  height: number | null
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    giphyEmbed: {
      insertGiphyEmbed: (attrs: { giphyUrl: string; title?: string; width?: number; height?: number }) => ReturnType
    }
  }
}

export const GiphyEmbedExtension = GiphyEmbedNode.extend({
  addCommands() {
    return {
      insertGiphyEmbed:
        (attrs) =>
        ({ chain, state }) => {
          const { $from } = state.selection
          const currentMarks = state.storedMarks ?? $from.marks()
          const marks = currentMarks.map((mark) => ({ type: mark.type.name, attrs: mark.attrs }))
          return chain()
            .insertContent([
              {
                type: this.name,
                attrs: {
                  giphyUrl: attrs.giphyUrl,
                  title: attrs.title ?? "",
                  width: attrs.width ?? null,
                  height: attrs.height ?? null,
                },
                marks,
              },
              { type: "text", text: " ", marks },
            ])
            .run()
        },
    }
  },

  addNodeView() {
    return ReactNodeViewRenderer(GiphyEmbedView)
  },
})
