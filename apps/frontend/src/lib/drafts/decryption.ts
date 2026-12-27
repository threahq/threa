import { serializeToMarkdown } from "@threahq/prosemirror"
import type { JSONContent } from "@threahq/types"
import type { AttachmentRef } from "@threahq/crypto"
import type { CachedDraft, DraftAttachment } from "@/db"
import { getCachedDecryption, requestDecryption, type DecryptCacheEntry } from "@/lib/crypto/decrypt-cache"
import { isSessionUnlocked, resolveDecryptContext } from "@/lib/crypto/decrypt-context"
import { rememberAttachmentRef } from "@/lib/crypto/attachment-crypto"
import { isEmptyContent } from "@/lib/prosemirror-utils"
import { stripMarkdownToInline } from "@/lib/markdown"
import type { useE2eSession } from "@/stores/e2e-session-store"

type E2eSession = ReturnType<typeof useE2eSession>

export type DraftDecryptionStatus = "none" | "plaintext" | "locked" | "pending" | "decrypted" | "failed"

export interface DraftDecryption {
  status: DraftDecryptionStatus
  contentJson: JSONContent | null
  attachments: DraftAttachment[]
}

function attachmentFromRef(ref: AttachmentRef): DraftAttachment {
  return { id: ref.attachmentId, filename: ref.filename, mimeType: ref.mimeType, sizeBytes: ref.sizeBytes }
}

export function isE2eUnlocked(session: E2eSession): boolean {
  return isSessionUnlocked(session)
}

export function resolveDraftDecryption(
  draft: CachedDraft | undefined,
  unlocked: boolean,
  cached: DecryptCacheEntry | undefined
): DraftDecryption {
  if (!draft) return { status: "none", contentJson: null, attachments: [] }
  if (draft.ciphertext == null)
    return { status: "plaintext", contentJson: draft.contentJson ?? null, attachments: draft.attachments }
  if (!unlocked) return { status: "locked", contentJson: null, attachments: [] }
  if (cached?.status === "decrypted" && cached.value)
    return {
      status: "decrypted",
      contentJson: cached.value.contentJson,
      attachments: (cached.value.attachmentRefs ?? []).map(attachmentFromRef),
    }
  if (cached?.status === "failed") return { status: "failed", contentJson: null, attachments: [] }
  return { status: "pending", contentJson: null, attachments: [] }
}

export function requestDraftDecryption(
  draft: CachedDraft,
  session: E2eSession,
  workspaceId: string,
  rootStreamId: string | null | undefined
): void {
  if (draft.ciphertext == null || !rootStreamId) return
  const ctx = resolveDecryptContext(workspaceId, rootStreamId, session, { rootStreamId })
  if (!ctx.ready) return
  const cached = getCachedDecryption(draft.id)
  if (cached && cached.status !== "pending") {
    if (cached.status === "decrypted") rememberDecryptedRefs(cached)
    return
  }
  void requestDecryption(
    draft.id,
    { contentMarkdown: "", ciphertext: draft.ciphertext, envelope: draft.envelope, sealedFor: null },
    ctx.opts
  ).then((entry) => {
    if (entry.status === "decrypted") rememberDecryptedRefs(entry)
  })
}

function rememberDecryptedRefs(entry: DecryptCacheEntry): void {
  for (const ref of entry.value?.attachmentRefs ?? []) rememberAttachmentRef(ref)
}

export function cachedDraftBody(draftId: string): JSONContent | null {
  const cached = getCachedDecryption(draftId)
  if (cached?.status !== "decrypted") return null
  return cached.value?.contentJson ?? null
}

export function cachedDraftAttachments(draftId: string): DraftAttachment[] {
  const cached = getCachedDecryption(draftId)
  if (cached?.status !== "decrypted") return []
  return (cached.value?.attachmentRefs ?? []).map(attachmentFromRef)
}

export type DraftPreviewStatus = "ready" | "decrypting" | "locked" | "failed"

export interface DraftPreview {
  text: string
  markdown: string
  attachmentCount: number
  status: DraftPreviewStatus
}

export function draftInlineText(contentJson: JSONContent | null | undefined): string {
  if (!contentJson || isEmptyContent(contentJson)) return ""
  return stripMarkdownToInline(serializeToMarkdown(contentJson)).trim()
}

export function draftMarkdown(contentJson: JSONContent | null | undefined): string {
  if (!contentJson || isEmptyContent(contentJson)) return ""
  return serializeToMarkdown(contentJson).trim()
}

export function draftDecryptionToPreview(decryption: DraftDecryption): DraftPreview {
  if (decryption.status === "plaintext" || decryption.status === "decrypted") {
    return {
      text: draftInlineText(decryption.contentJson),
      markdown: draftMarkdown(decryption.contentJson),
      attachmentCount: decryption.attachments.length,
      status: "ready",
    }
  }
  if (decryption.status === "failed") return { text: "", markdown: "", attachmentCount: 0, status: "failed" }
  if (decryption.status === "locked") return { text: "", markdown: "", attachmentCount: 0, status: "locked" }
  return { text: "", markdown: "", attachmentCount: 0, status: "decrypting" }
}

export function draftEmptyBodyLabel(attachmentCount: number): string {
  if (attachmentCount > 0) return `${attachmentCount} attachment${attachmentCount === 1 ? "" : "s"}`
  return "Empty draft"
}

export function draftPreviewStatusLabel(status: Exclude<DraftPreviewStatus, "ready">): string {
  if (status === "decrypting") return "Decrypting…"
  if (status === "failed") return "Couldn't decrypt"
  return "Encrypted draft"
}
