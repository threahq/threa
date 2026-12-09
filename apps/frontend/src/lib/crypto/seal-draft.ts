import { serializeToMarkdown } from "@threahq/prosemirror"
import type { JSONContent } from "@threahq/types"
import type { AttachmentRef } from "@threahq/crypto"
import { sealOutgoingMessage } from "./seal-send"

export interface SealedDraftFields {
  ciphertext: string
  envelope: unknown
  e2eVersion: number
  contentMarkdown: string
  attachmentRefs: AttachmentRef[]
}

export async function sealDraftContent(input: {
  workspaceId: string
  senderId: string
  streamId: string
  draftId: string
  contentJson: JSONContent
  attachmentIds?: string[]
}): Promise<SealedDraftFields> {
  const contentMarkdown = serializeToMarkdown(input.contentJson)
  const { e2eFields, attachmentRefs } = await sealOutgoingMessage({
    workspaceId: input.workspaceId,
    senderId: input.senderId,
    streamId: input.streamId,
    messageId: input.draftId,
    contentMarkdown,
    attachmentIds: input.attachmentIds,
    draftContentJson: input.contentJson,
  })
  return {
    ciphertext: e2eFields.ciphertext,
    envelope: e2eFields.envelope,
    e2eVersion: e2eFields.e2eVersion,
    contentMarkdown,
    attachmentRefs: attachmentRefs ?? [],
  }
}
