import type { Querier } from "../../db"
import { SharedMessageRepository } from "../messaging"
import { AttachmentReferenceRepository } from "./reference-repository"
import type { Attachment } from "./repository"

export async function isAttachmentReadableViaShareOrReference(
  db: Querier,
  attachment: Pick<Attachment, "id" | "messageId">,
  workspaceId: string,
  userId: string
): Promise<boolean> {
  if (attachment.messageId) {
    const granted = await SharedMessageRepository.listSourcesGrantedToViewer(db, workspaceId, userId, [
      attachment.messageId,
    ])
    if (granted.has(attachment.messageId)) return true
  }
  return AttachmentReferenceRepository.hasViewerAccessByReference(db, workspaceId, userId, attachment.id)
}

export function unboundAttachmentBlockedForCaller(
  attachment: Pick<Attachment, "streamId" | "uploadedBy">,
  userId: string
): boolean {
  return !attachment.streamId && attachment.uploadedBy !== userId
}
