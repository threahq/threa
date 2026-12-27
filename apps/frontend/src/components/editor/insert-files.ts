import type { Editor } from "@tiptap/core"
import type { UploadResult } from "@/hooks/use-attachments"
import { isRenderableImageAttachment, isVideoAttachment } from "@/lib/attachment-kind"
import type { AttachmentDisplay, AttachmentReferenceAttrs } from "./attachment-reference-extension"

export function namePastedImages(files: File[], existingImageCount: number): File[] {
  let pastedImages = 0
  return files.map((file) => {
    if (!file.type.startsWith("image/")) return file
    pastedImages++
    const ext = file.name.split(".").pop() || "png"
    return new File([file], `pasted-image-${existingImageCount + pastedImages}.${ext}`, { type: file.type })
  })
}

interface InsertFilesOptions {
  isStillTargeting?: () => boolean
  onPlaceholdersInserted?: (tempIds: string[]) => void
  onUploadFailed?: (tempId: string, error: unknown) => void
  mediaDisplay?: AttachmentDisplay
}

export function settleUpload(editor: Editor, settle: () => boolean): void {
  if (settle()) return
  const settleOnceRestored = () => {
    if (settle()) editor.off("update", settleOnceRestored)
  }
  editor.on("update", settleOnceRestored)
}

export function insertFilesIntoEditor(
  editor: Editor,
  files: File[],
  uploadFile: (file: File) => Promise<UploadResult>,
  { isStillTargeting = () => true, onPlaceholdersInserted, onUploadFailed, mediaDisplay }: InsertFilesOptions = {}
): boolean {
  if (editor.isDestroyed || files.length === 0) return false
  const batchId = `${Date.now()}_${Math.random().toString(36).slice(2)}`
  const insertions = files.map((file, index) => {
    const tempId = `temp_${batchId}_${index}`
    const attrs: AttachmentReferenceAttrs = {
      id: tempId,
      filename: file.name,
      mimeType: file.type || "application/octet-stream",
      sizeBytes: file.size,
      status: "uploading",
      imageIndex: null,
      error: null,
    }
    if (mediaDisplay && (isRenderableImageAttachment(attrs) || isVideoAttachment(attrs))) attrs.display = mediaDisplay
    return { file, tempId, isImage: file.type.startsWith("image/"), attrs }
  })

  if (!editor.commands.insertAttachmentReferences(insertions.map(({ attrs }) => attrs))) return false
  onPlaceholdersInserted?.(insertions.map(({ tempId }) => tempId))

  const update = (tempId: string, updates: Partial<AttachmentReferenceAttrs>) =>
    settleUpload(editor, () => editor.commands.updateAttachmentReference(tempId, updates))
  const stillTargets = () => !editor.isDestroyed && isStillTargeting()
  for (const { file, tempId, isImage } of insertions) {
    void (async () => {
      try {
        const result = await uploadFile(file)
        if (!stillTargets()) return
        if (result.attachment.status === "error" && onUploadFailed) {
          return onUploadFailed(tempId, new Error(result.attachment.error || "Upload failed"))
        }
        update(tempId, {
          id: result.attachment.id,
          status: result.attachment.status === "error" ? "error" : "uploaded",
          imageIndex: isImage ? result.imageIndex : null,
          error: result.attachment.error || null,
        })
      } catch (err) {
        if (!stillTargets()) return
        if (onUploadFailed) return onUploadFailed(tempId, err)
        update(tempId, {
          status: "error",
          error: err instanceof Error ? err.message : "Upload failed",
        })
      }
    })()
  }

  return true
}
