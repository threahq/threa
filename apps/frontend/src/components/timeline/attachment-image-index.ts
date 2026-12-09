import type { PendingAttachment } from "@/hooks/use-attachments"

export function isMaterializableAttachment(attachment: PendingAttachment): boolean {
  return attachment.status !== "error" && !attachment.id.startsWith("temp_")
}

export function buildImageIndexByAttachment(attachments: readonly PendingAttachment[]): Map<PendingAttachment, number> {
  const indexes = new Map<PendingAttachment, number>()
  let nextIndex = 1
  for (const attachment of attachments) {
    if (!isMaterializableAttachment(attachment)) continue
    if (attachment.mimeType.startsWith("image/")) indexes.set(attachment, nextIndex++)
  }
  return indexes
}
