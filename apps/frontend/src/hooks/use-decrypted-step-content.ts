import { useEffect, useMemo, useSyncExternalStore } from "react"
import { TRACE_SOURCE_TYPES, type AgentSessionStep, type TraceSource, type TraceSourceType } from "@threahq/types"
import type { SealedSourceItem } from "@threahq/crypto"
import {
  getCachedDecryption,
  requestDecryption,
  subscribeToDecryption,
  type DecryptCacheEntry,
} from "@/lib/crypto/decrypt-cache"
import { pickDecryptStreamFields, resolveDecryptContext } from "@/lib/crypto/decrypt-context"
import { useE2eSession } from "@/stores/e2e-session-store"
import { useStreamFromStore } from "@/stores/stream-store"

export type DecryptedStepContent =
  | { status: "plaintext"; content: string | undefined }
  | { status: "locked"; content: undefined }
  | { status: "pending"; content: undefined }
  | { status: "decrypted"; content: string; sources: TraceSource[] }
  | { status: "failed"; content: undefined }

function readSealedStep(step: AgentSessionStep): { ciphertext: string; envelope: unknown } | null {
  if (typeof step.contentCiphertext !== "string" || !step.contentEnvelope) return null
  return { ciphertext: step.contentCiphertext, envelope: step.contentEnvelope }
}

export function useDecryptedStepContent(
  step: AgentSessionStep,
  workspaceId: string,
  streamId: string,
  userId: string | null,
  senderId: string | null
): DecryptedStepContent {
  const session = useE2eSession(workspaceId, userId ?? "")
  const cacheKey = step.id
  const stream = useStreamFromStore(workspaceId, streamId, pickDecryptStreamFields)
  const ctx = resolveDecryptContext(workspaceId, streamId, session, stream)
  const opts = ctx.ready ? ctx.opts : null

  const cached = useSyncExternalStore<DecryptCacheEntry | undefined>(
    (listener) => subscribeToDecryption(cacheKey, listener),
    () => getCachedDecryption(cacheKey),
    () => undefined
  )

  const sealed = useMemo(() => readSealedStep(step), [step])
  const needsDecrypt =
    !!sealed && opts !== null && senderId !== null && (cached === undefined || cached.status === "pending")

  useEffect(() => {
    if (!needsDecrypt || !sealed || !opts || senderId === null) return
    void requestDecryption(
      cacheKey,
      {
        contentMarkdown: "",
        envelope: sealed.envelope,
        ciphertext: sealed.ciphertext,
        sealedFor: { messageIds: [step.id], senderId },
      },
      opts
    )
  }, [
    needsDecrypt,
    sealed,
    senderId,
    step.id,
    opts?.privateKey,
    opts?.recipientKeyId,
    opts?.workspaceId,
    opts?.streamId,
    opts?.rootStreamId,
    cacheKey,
  ])

  if (!sealed) return { status: "plaintext", content: step.content }
  if (!ctx.ready && ctx.reason === "locked") return { status: "locked", content: undefined }
  if (cached?.status === "decrypted" && cached.value) {
    return {
      status: "decrypted",
      content: cached.value.contentMarkdown,
      sources: toTraceSources(cached.value.sources ?? []),
    }
  }
  if (cached?.status === "failed") return { status: "failed", content: undefined }
  return { status: "pending", content: undefined }
}

function toTraceSources(sources: SealedSourceItem[]): TraceSource[] {
  return sources.map((s) => {
    const domain = domainOf(s.url)
    return {
      type: isTraceSourceType(s.type) ? s.type : "web",
      title: s.title,
      url: s.url,
      ...(domain ? { domain } : {}),
      ...(s.snippet ? { snippet: s.snippet } : {}),
    }
  })
}

function isTraceSourceType(type: string | undefined): type is TraceSourceType {
  return type !== undefined && (TRACE_SOURCE_TYPES as readonly string[]).includes(type)
}

function domainOf(url: string): string | undefined {
  try {
    return new URL(url).hostname || undefined
  } catch {
    return undefined
  }
}
