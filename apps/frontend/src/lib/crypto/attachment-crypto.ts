import { type AttachmentRef } from "@threahq/crypto"
import { registerDecryptedCache } from "./decrypted-cache"

export { decryptAttachmentBytes, encryptAttachmentBytes, type AttachmentRef } from "@threahq/crypto"

const pendingRefs = new Map<string, AttachmentRef>()

export function rememberAttachmentRef(ref: AttachmentRef): void {
  pendingRefs.set(ref.attachmentId, ref)
}

export function getAttachmentRef(attachmentId: string): AttachmentRef | null {
  return pendingRefs.get(attachmentId) ?? null
}

export function clearAttachmentRefCache(): void {
  pendingRefs.clear()
}

registerDecryptedCache(clearAttachmentRefCache)
