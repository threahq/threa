import { useEffect, useMemo, useSyncExternalStore } from "react"
import type { JSONContent, StreamEvent } from "@threahq/types"
import {
  getCachedDecryption,
  requestDecryption,
  subscribeToDecryption,
  type DecryptCacheEntry,
} from "@/lib/crypto/decrypt-cache"
import { pickDecryptStreamFields, resolveDecryptContext } from "@/lib/crypto/decrypt-context"
import { useE2eSession } from "@/stores/e2e-session-store"
import { useStreamFromStore } from "@/stores/stream-store"
import type { AttachmentRef } from "@/lib/crypto/attachment-crypto"
import { readSealedMessageEvent } from "@/lib/crypto/message-envelope"
import type { SealedSourceItem } from "@threahq/crypto"

export type DecryptedMessageContent =
  | { status: "plaintext"; contentMarkdown: string; contentJson: JSONContent | undefined }
  | { status: "locked" }
  | { status: "pending" }
  | {
      status: "decrypted"
      contentMarkdown: string
      contentJson: JSONContent
      attachmentRefs: AttachmentRef[]
      sources: SealedSourceItem[]
    }
  | { status: "failed" }

export function useDecryptedMessageContent(
  event: StreamEvent,
  workspaceId: string,
  userId: string | null
): DecryptedMessageContent {
  const session = useE2eSession(workspaceId, userId ?? "")
  const eventId = event.id
  const stream = useStreamFromStore(workspaceId, event.streamId, pickDecryptStreamFields)
  const ctx = resolveDecryptContext(workspaceId, event.streamId, session, stream)
  const opts = ctx.ready ? ctx.opts : null

  const cached = useSyncExternalStore<DecryptCacheEntry | undefined>(
    (listener) => subscribeToDecryption(eventId, listener),
    () => getCachedDecryption(eventId),
    () => undefined
  )

  const envelopePayload = useMemo(() => readSealedMessageEvent(event), [event])
  const needsDecrypt = !!envelopePayload && opts !== null && (cached === undefined || cached.status === "pending")

  useEffect(() => {
    if (!needsDecrypt || !envelopePayload || !opts) return
    void requestDecryption(
      eventId,
      {
        contentMarkdown: envelopePayload.contentMarkdown ?? "",
        envelope: envelopePayload.envelope,
        ciphertext: envelopePayload.ciphertext,
        sealedFor: envelopePayload.sealedFor,
      },
      opts
    )
  }, [
    needsDecrypt,
    envelopePayload,
    opts?.privateKey,
    opts?.recipientKeyId,
    opts?.workspaceId,
    opts?.streamId,
    opts?.rootStreamId,
    eventId,
  ])

  if (!envelopePayload) {
    const payload = event.payload as { contentMarkdown?: unknown; contentJson?: unknown } | undefined
    return {
      status: "plaintext",
      contentMarkdown: typeof payload?.contentMarkdown === "string" ? payload.contentMarkdown : "",
      contentJson: payload?.contentJson as JSONContent | undefined,
    }
  }

  if (!ctx.ready && ctx.reason === "locked") return { status: "locked" }
  if (cached?.status === "decrypted" && cached.value) {
    return {
      status: "decrypted",
      contentMarkdown: cached.value.contentMarkdown,
      contentJson: cached.value.contentJson,
      attachmentRefs: cached.value.attachmentRefs ?? [],
      sources: cached.value.sources ?? [],
    }
  }
  if (cached?.status === "failed") return { status: "failed" }
  return { status: "pending" }
}
