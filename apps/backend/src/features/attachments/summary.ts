import {
  isAudioAttachment,
  type AttachmentAudioSummary,
  type AttachmentSummary,
  type AttachmentUploadStatus,
} from "@threahq/types"
import type { Querier } from "../../db"
import type { Attachment } from "./repository"
import { AttachmentUploadRepository } from "./upload-repository"
import { isVideoAttachment } from "./video"
import { isImageAttachment } from "./image-caption"
import { isAttachmentSafeForSharing } from "./upload-safety-policy"

export async function fetchUploadStatuses(
  client: Querier,
  workspaceId: string,
  attachments: Attachment[]
): Promise<Map<string, AttachmentUploadStatus>> {
  const pendingIds = attachments.filter((a) => !isAttachmentSafeForSharing(a.safetyStatus)).map((a) => a.id)
  if (pendingIds.length === 0) return new Map()
  const uploads = await AttachmentUploadRepository.findByAttachmentIds(client, workspaceId, pendingIds)
  return new Map([...uploads].map(([id, upload]) => [id, upload.status]))
}

export async function hydrateAttachmentSummaries(
  client: Querier,
  workspaceId: string,
  attachmentsByMessage: Map<string, Attachment[]>
): Promise<Map<string, AttachmentSummary[]>> {
  const uploadStatuses = await fetchUploadStatuses(client, workspaceId, [...attachmentsByMessage.values()].flat())
  return new Map(
    [...attachmentsByMessage].map(([messageId, rows]) => [
      messageId,
      rows.map((a) => toAttachmentSummary(a, uploadStatuses.get(a.id))),
    ])
  )
}

export function toAttachmentSummary(a: Attachment, uploadStatus?: AttachmentUploadStatus): AttachmentSummary {
  const isImage = isImageAttachment(a.mimeType, a.filename)
  return {
    id: a.id,
    filename: a.filename,
    mimeType: a.mimeType,
    sizeBytes: a.sizeBytes,
    ...(!isAttachmentSafeForSharing(a.safetyStatus) && { safetyStatus: a.safetyStatus }),
    ...(uploadStatus && { uploadStatus }),
    ...(isVideoAttachment(a.mimeType, a.filename) && { processingStatus: a.processingStatus }),
    ...(isImage && a.width != null && a.height != null && { width: a.width, height: a.height }),
    ...(isAudioAttachment(a.mimeType, a.filename) && { audio: toAttachmentAudioSummary(a) }),
  }
}

export function toAttachmentAudioSummary(a: Attachment): AttachmentAudioSummary {
  return {
    status: a.processingStatus,
    ...(a.durationMs != null && { durationMs: a.durationMs }),
    ...(a.waveform != null && { waveform: a.waveform }),
    ...(a.normalizedAudioStoragePath != null && { normalized: true as const }),
  }
}
