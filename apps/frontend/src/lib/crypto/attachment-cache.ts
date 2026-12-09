import { createDecryptedCache, type DecryptStatus } from "./decrypted-cache"

export interface AttachmentBytesEntry {
  status: DecryptStatus
  value: Blob | null
}

const cache = createDecryptedCache<AttachmentBytesEntry>({
  subscription: "per-key",
  lru: 64,
  retryFailed: true,
  pending: () => ({ status: "pending", value: null }),
})

export function getCachedAttachmentBytes(attachmentId: string): AttachmentBytesEntry | undefined {
  return cache.peek(attachmentId)
}

export function subscribeToAttachmentBytes(attachmentId: string, listener: () => void): () => void {
  return cache.subscribe(attachmentId, listener)
}

export function requestAttachmentBytes(
  attachmentId: string,
  fetchDecrypt: () => Promise<Blob>
): Promise<AttachmentBytesEntry> {
  return cache.request(attachmentId, async () => {
    try {
      return { status: "decrypted", value: await fetchDecrypt() }
    } catch {
      return { status: "failed", value: null }
    }
  })
}

export function clearAttachmentBytesCache(): void {
  cache.clear()
}
