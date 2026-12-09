import type { Editor } from "@tiptap/core"
import { StreamTypes } from "@threahq/types"
import { classifyDraftLink } from "@/lib/in-app-links"
import { getCachedWorkspaceTables, indexStreams } from "@/stores/workspace-store"

const focusAt = (editor: Editor, at: number) => editor.commands.focus(Math.max(at, 1))

export function tryInsertInAppLinkChip(editor: Editor, text: string, at?: number): boolean {
  const ref = classifyDraftLink(text.trim())
  if (!ref || (ref.kind !== "stream" && ref.kind !== "message" && ref.kind !== "conversation")) return false
  if (at !== undefined) focusAt(editor, at)
  editor.commands.insertInAppLink({
    url: ref.url,
    streamId: ref.kind === "conversation" ? null : ref.streamId,
    messageId: ref.kind === "message" ? ref.messageId : null,
  })
  return true
}

export function tryInsertDocChip(
  editor: Editor,
  text: string,
  { workspaceId, selfDocId }: { workspaceId: string; selfDocId?: string },
  at?: number
): boolean {
  const ref = classifyDraftLink(text.trim())
  if (ref?.kind !== "stream" || ref.streamId === selfDocId) return false
  const doc = indexStreams(getCachedWorkspaceTables(workspaceId).streams ?? []).get(ref.streamId)
  if (doc?.type !== StreamTypes.DOC || doc.archivedAt) return false
  const $at = at === undefined ? editor.state.selection.$from : editor.state.doc.resolve(at)
  if ($at.parent.type.spec.code) return false
  if (at !== undefined) focusAt(editor, at)
  editor.commands.insertDocEmbed({ docId: doc.id, title: doc.displayName ?? "" })
  return true
}
