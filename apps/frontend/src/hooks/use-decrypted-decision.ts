import { useEffect, useMemo, useSyncExternalStore } from "react"
import type { StreamEnvelope } from "@threahq/crypto"
import type { DecisionRequest, DecisionResolution, SealedDecisionContent } from "@threahq/types"
import {
  getCachedSealedDecision,
  getCachedSealedDecisionNote,
  primeSealedDecisionNote,
  requestSealedDecision,
  requestSealedDecisionNote,
  sealedDecisionCacheKey,
  subscribeSealedDecision,
  subscribeSealedDecisionNote,
} from "@/lib/crypto/decision-cache"
import { sealDecisionNote, type SealedDecisionWire } from "@/lib/crypto/decision-card"
import { pickDecryptStreamFields, resolveDecryptContext } from "@/lib/crypto/decrypt-context"
import { useE2eSession } from "@/stores/e2e-session-store"
import { useStreamFromStore } from "@/stores/stream-store"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"

type SealNote = (note: string) => Promise<{ ciphertext: string; envelope: StreamEnvelope }>

type DecryptedDecisionState =
  | { status: "plaintext"; content: null; note: null }
  | { status: "locked" | "pending" | "failed"; content: null; note: null }
  | { status: "decrypted"; content: SealedDecisionContent; note: string | null }

export type DecryptedDecision = DecryptedDecisionState & { sealNote: SealNote | null }

function readSealedCard(decision: DecisionRequest | undefined): SealedDecisionWire | null {
  if (!decision?.ciphertext || !decision.envelope || !decision.requesterBotId) return null
  return {
    streamId: decision.streamId,
    decisionId: decision.id,
    requesterBotId: decision.requesterBotId,
    ciphertext: decision.ciphertext,
    envelope: decision.envelope,
  }
}

export function useDecryptedDecision(
  workspaceId: string,
  decision: DecisionRequest | undefined,
  resolution: DecisionResolution | undefined
): DecryptedDecision {
  const userId = useWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, userId ?? "")
  const sealed = useMemo(() => readSealedCard(decision), [decision])
  const stream = useStreamFromStore(workspaceId, sealed?.streamId, pickDecryptStreamFields)
  const ctx = resolveDecryptContext(workspaceId, sealed?.streamId ?? "", session, stream)
  const opts = sealed && ctx.ready ? ctx.opts : null

  const cardKey = sealed ? sealedDecisionCacheKey(sealed.decisionId, sealed.ciphertext) : ""
  const cachedCard = useSyncExternalStore(
    (listener) => subscribeSealedDecision(cardKey, listener),
    () => getCachedSealedDecision(cardKey),
    () => undefined
  )

  const noteCiphertext = sealed && resolution?.noteCiphertext ? resolution.noteCiphertext : null
  const noteKey = sealed && noteCiphertext ? sealedDecisionCacheKey(sealed.decisionId, noteCiphertext) : ""
  const cachedNote = useSyncExternalStore(
    (listener) => subscribeSealedDecisionNote(noteKey, listener),
    () => getCachedSealedDecisionNote(noteKey),
    () => undefined
  )

  const cardStatus = cachedCard?.status
  useEffect(() => {
    if (!sealed || !opts) return
    if (cardStatus === "decrypted" || cardStatus === "failed") return
    void requestSealedDecision(cardKey, sealed, opts)
  }, [
    sealed,
    cardKey,
    cardStatus,
    opts?.privateKey,
    opts?.recipientKeyId,
    opts?.workspaceId,
    opts?.streamId,
    opts?.rootStreamId,
  ])

  const noteStatus = cachedNote?.status
  const noteEnvelope = resolution?.noteEnvelope
  const decidedBy = resolution?.decidedBy
  useEffect(() => {
    if (!sealed || !opts || !noteCiphertext || !noteEnvelope || !decidedBy) return
    if (noteStatus === "decrypted" || noteStatus === "failed") return
    void requestSealedDecisionNote(
      noteKey,
      {
        streamId: sealed.streamId,
        decisionId: sealed.decisionId,
        decidedBy,
        ciphertext: noteCiphertext,
        envelope: noteEnvelope,
      },
      opts
    )
  }, [
    sealed,
    noteKey,
    noteStatus,
    noteCiphertext,
    noteEnvelope,
    decidedBy,
    opts?.privateKey,
    opts?.recipientKeyId,
    opts?.workspaceId,
    opts?.streamId,
    opts?.rootStreamId,
  ])

  const keyStreamId = stream?.rootStreamId ?? sealed?.streamId
  const sealNote = useMemo<SealNote | null>(() => {
    if (!sealed || !userId || !keyStreamId) return null
    return async (note: string) => {
      const result = await sealDecisionNote({
        workspaceId,
        keyStreamId,
        streamId: sealed.streamId,
        decisionId: sealed.decisionId,
        decidedBy: userId,
        note,
      })
      primeSealedDecisionNote(sealedDecisionCacheKey(sealed.decisionId, result.ciphertext), note)
      return result
    }
  }, [sealed, userId, keyStreamId, workspaceId])

  if (!sealed) return { status: "plaintext", content: null, note: null, sealNote: null }
  if (!ctx.ready && ctx.reason === "locked") return { status: "locked", content: null, note: null, sealNote }
  if (cachedCard?.status === "decrypted" && cachedCard.value) {
    return { status: "decrypted", content: cachedCard.value, note: cachedNote?.value ?? null, sealNote }
  }
  if (cachedCard?.status === "failed") return { status: "failed", content: null, note: null, sealNote }
  return { status: "pending", content: null, note: null, sealNote }
}
