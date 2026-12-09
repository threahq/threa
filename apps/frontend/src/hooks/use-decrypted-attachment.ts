import { useEffect, useMemo, useSyncExternalStore } from "react"
import { attachmentsApi } from "@/api"
import { decryptAttachmentBytes, type AttachmentRef } from "@/lib/crypto/attachment-crypto"
import {
  getCachedAttachmentBytes,
  requestAttachmentBytes,
  subscribeToAttachmentBytes,
  type AttachmentBytesEntry,
} from "@/lib/crypto/attachment-cache"

export type DecryptedAttachment = { status: "pending" } | { status: "ready"; url: string } | { status: "failed" }

export async function fetchAndDecryptAttachment(workspaceId: string, ref: AttachmentRef): Promise<Blob> {
  const url = await attachmentsApi.getDownloadUrl(workspaceId, ref.attachmentId, { variant: "raw" })
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Attachment fetch failed (${res.status})`)
  const ciphertext = new Uint8Array(await res.arrayBuffer())
  const plaintext = await decryptAttachmentBytes({ ciphertext, key: ref.key, iv: ref.iv })
  return new Blob([plaintext], { type: ref.mimeType })
}

export function useDecryptedAttachment(workspaceId: string, ref: AttachmentRef): DecryptedAttachment {
  const attachmentId = ref.attachmentId

  const cached = useSyncExternalStore<AttachmentBytesEntry | undefined>(
    (listener) => subscribeToAttachmentBytes(attachmentId, listener),
    () => getCachedAttachmentBytes(attachmentId),
    () => undefined
  )

  const status = cached?.status
  useEffect(() => {
    if (status === undefined || status === "pending") {
      void requestAttachmentBytes(attachmentId, () => fetchAndDecryptAttachment(workspaceId, ref))
    }
  }, [attachmentId, workspaceId, status])

  const blob = cached?.status === "decrypted" ? cached.value : null
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob])
  useEffect(() => {
    if (!url) return
    return () => URL.revokeObjectURL(url)
  }, [url])

  if (cached?.status === "failed") return { status: "failed" }
  if (url) return { status: "ready", url }
  return { status: "pending" }
}
