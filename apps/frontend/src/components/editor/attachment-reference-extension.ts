import { AttachmentReferenceNode } from "@threahq/prosemirror/schema"
import { ReactNodeViewRenderer } from "@tiptap/react"
import { updateWithDecorations } from "./update-with-decorations"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { isRenderableImageAttachment, isVideoAttachment } from "@/lib/attachment-kind"
import { AttachmentReferenceView } from "./attachment-reference-view"

export type AttachmentStatus = "uploading" | "uploaded" | "error"

export type AttachmentDisplay = "pill" | "inline"

export interface AttachmentReferenceAttrs {
  id: string
  filename: string
  mimeType: string
  sizeBytes: number | null
  status: AttachmentStatus
  imageIndex: number | null
  error: string | null
  display?: AttachmentDisplay
}

export function mediaReferenceDisplay(
  node: ProseMirrorNode,
  { videos }: { videos: boolean }
): AttachmentDisplay | null {
  if (node.type.name !== "attachmentReference") return null
  const attrs = node.attrs as AttachmentReferenceAttrs
  if (!isRenderableImageAttachment(attrs) && !(videos && isVideoAttachment(attrs))) return null
  return attrs.display === "inline" ? "inline" : "pill"
}

export function toggledDisplay(display: AttachmentDisplay): AttachmentDisplay {
  return display === "inline" ? "pill" : "inline"
}

export function displayToggleLabel(display: AttachmentDisplay, video: boolean): string {
  if (display === "inline") return "Show as chip"
  return video ? "Show as video" : "Show as image"
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    attachmentReference: {
      insertAttachmentReference: (attrs: AttachmentReferenceAttrs) => ReturnType
      insertAttachmentReferences: (attrs: AttachmentReferenceAttrs[]) => ReturnType
      updateAttachmentReference: (tempId: string, updates: Partial<AttachmentReferenceAttrs>) => ReturnType
      removeAttachmentReferences: (attachmentId: string) => ReturnType
    }
  }
}

export const AttachmentReferenceExtension = AttachmentReferenceNode.extend({
  addNodeView() {
    return ReactNodeViewRenderer(AttachmentReferenceView, { update: updateWithDecorations })
  },

  addCommands() {
    return {
      insertAttachmentReference:
        (attrs) =>
        ({ commands }) =>
          commands.insertAttachmentReferences([attrs]),

      insertAttachmentReferences:
        (references) =>
        ({ chain, state }) => {
          if (references.length === 0) return false

          const { $from } = state.selection
          const { storedMarks } = state
          const currentMarks = storedMarks || $from.marks()
          const marks = currentMarks.map((mark: { type: { name: string }; attrs: Record<string, unknown> }) => ({
            type: mark.type.name,
            attrs: mark.attrs,
          }))
          const nodeBefore = $from.nodeBefore
          const isLineStart = $from.parentOffset === 0 || nodeBefore?.type.name === "hardBreak"
          let charBefore = ""
          if (nodeBefore?.isText) charBefore = nodeBefore.text?.slice(-1) ?? ""
          else if (nodeBefore) charBefore = "\uFFFC"
          const needsLeadingSpace = !isLineStart && charBefore !== "" && !/\s/u.test(charBefore)

          return chain()
            .insertContent([
              ...(needsLeadingSpace ? [{ type: "text", text: " ", marks }] : []),
              ...references.flatMap((attrs) => [
                { type: "attachmentReference", attrs, marks },
                { type: "text", text: " ", marks },
              ]),
            ])
            .run()
        },

      updateAttachmentReference:
        (tempId, updates) =>
        ({ tr, state, dispatch }) => {
          if (!dispatch) return false

          let found = false
          state.doc.descendants((node, pos) => {
            if (node.type.name === "attachmentReference" && node.attrs.id === tempId) {
              const newAttrs = { ...node.attrs, ...updates }
              tr.setNodeMarkup(pos, undefined, newAttrs)
              found = true
              return false
            }
            return true
          })

          if (found) {
            dispatch(tr.setMeta("addToHistory", false))
            return true
          }
          return false
        },

      removeAttachmentReferences:
        (attachmentId) =>
        ({ tr, state, dispatch }) => {
          const ranges: Array<{ from: number; to: number }> = []
          state.doc.descendants((node, pos) => {
            if (node.type.name === "attachmentReference" && node.attrs.id === attachmentId) {
              ranges.push({ from: pos, to: pos + node.nodeSize })
            }
            return true
          })
          if (ranges.length === 0) return false
          if (!dispatch) return true

          for (const range of ranges.reverse()) tr.delete(range.from, range.to)
          dispatch(tr)
          return true
        },
    }
  },
})
