import { getE2eSessionState } from "@/stores/e2e-session-store"
import { resolveCurrentStreamKey } from "@/lib/crypto/stream-key-cache"
import { sealStreamMessage, type SealStreamMessageResult } from "@/lib/crypto/message-envelope"
import { getAttachmentRef, type AttachmentRef } from "@/lib/crypto/attachment-crypto"

export interface SealOutgoingMessageInput {
  workspaceId: string
  senderId: string
  streamId: string
  messageId: string
  contentMarkdown: string
  attachmentIds?: string[]
  draftContentJson?: unknown
}

export interface SealOutgoingMessageResult {
  e2eFields: SealStreamMessageResult
  attachmentRefs?: AttachmentRef[]
  owner: { keyId: string; privateKey: CryptoKey }
}

export async function sealOutgoingMessage(input: SealOutgoingMessageInput): Promise<SealOutgoingMessageResult> {
  const session = getE2eSessionState(input.workspaceId, input.senderId)
  if (session.status !== "unlocked" || !session.privateKey || !session.keyId) {
    throw new Error("Unlock encrypted scratchpads before sending")
  }
  let attachmentRefs: AttachmentRef[] | undefined
  if (input.attachmentIds && input.attachmentIds.length > 0) {
    attachmentRefs = input.attachmentIds.map((id) => {
      const ref = getAttachmentRef(id)
      if (!ref) {
        throw new Error("Re-attach the file before sending — its encryption key was lost on reload")
      }
      return ref
    })
  }
  const streamKey = await resolveCurrentStreamKey({
    workspaceId: input.workspaceId,
    streamId: input.streamId,
    recipientKeyId: session.keyId,
    privateKey: session.privateKey,
  })
  if (!streamKey) {
    throw new Error("You don't have access to this encrypted scratchpad's key")
  }
  const e2eFields = await sealStreamMessage({
    contentMarkdown: input.contentMarkdown,
    streamId: input.streamId,
    messageId: input.messageId,
    senderId: input.senderId,
    ssk: streamKey.key,
    keyGeneration: streamKey.keyGeneration,
    attachmentRefs,
    draftContentJson: input.draftContentJson,
  })
  return { e2eFields, attachmentRefs, owner: { keyId: session.keyId, privateKey: session.privateKey } }
}
