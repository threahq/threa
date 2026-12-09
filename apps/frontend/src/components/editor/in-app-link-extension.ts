import { InAppLinkNode } from "@threahq/prosemirror/schema"
import { ReactNodeViewRenderer } from "@tiptap/react"
import { InAppLinkView } from "./in-app-link-view"

export interface InAppLinkAttrs {
  url: string
  streamId: string | null
  messageId: string | null
  name: string
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    inAppLink: {
      insertInAppLink: (attrs: {
        url: string
        streamId?: string | null
        messageId?: string | null
        name?: string
      }) => ReturnType
    }
  }
}

export const InAppLinkExtension = InAppLinkNode.extend({
  addCommands() {
    return {
      insertInAppLink:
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
                  url: attrs.url,
                  streamId: attrs.streamId ?? null,
                  messageId: attrs.messageId ?? null,
                  name: attrs.name ?? "",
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
    return ReactNodeViewRenderer(InAppLinkView)
  },
})
