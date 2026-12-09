import type { PendingAttachment } from "@/hooks/use-attachments"
import { buildImageIndexByAttachment } from "@/components/timeline/attachment-image-index"
import { rankMatches } from "@/lib/match-score"

export type AttachmentPickerOption =
  | {
      kind: "attachment"
      attachment: PendingAttachment
      imageIndex: number | null
    }
  | { kind: "upload" }

export function attachmentPickerOptionKey(option: AttachmentPickerOption): string {
  return option.kind === "upload" ? "upload" : option.attachment.id
}

export function buildAttachmentPickerOptions(attachments: readonly PendingAttachment[]): AttachmentPickerOption[] {
  const imageIndexes = buildImageIndexByAttachment(attachments)
  return attachments.map((attachment) => ({
    kind: "attachment" as const,
    attachment,
    imageIndex: imageIndexes.get(attachment) ?? null,
  }))
}

export function filterAttachmentPickerOptions(
  options: readonly AttachmentPickerOption[],
  query: string,
  includeUpload: boolean
): AttachmentPickerOption[] {
  const attachments = options.filter((option) => option.kind === "attachment")
  const ranked = rankMatches(attachments, query.trim(), (option) => ({
    labels: [option.kind === "attachment" ? option.attachment.filename : ""],
  }))
  return includeUpload ? [...ranked, { kind: "upload" }] : ranked
}
