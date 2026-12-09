import type { SealedDecisionContent } from "@threahq/types"
import { createDecryptedCache, type DecryptStatus } from "./decrypted-cache"
import { tryOpenSealedDecision, tryOpenSealedDecisionNote, type SealedDecisionWire } from "./decision-card"
import type { DecryptMessageOpts } from "./message-envelope"

interface CardEntry {
  status: DecryptStatus
  value: SealedDecisionContent | null
}

interface NoteEntry {
  status: DecryptStatus
  value: string | null
}

const cards = createDecryptedCache<CardEntry>({
  subscription: "per-key",
  lru: 200,
  retryFailed: true,
  pending: () => ({ status: "pending", value: null }),
})

const notes = createDecryptedCache<NoteEntry>({
  subscription: "per-key",
  lru: 200,
  retryFailed: true,
  pending: () => ({ status: "pending", value: null }),
})

export function sealedDecisionCacheKey(decisionId: string, ciphertext: string): string {
  return `${decisionId}:${ciphertext}`
}

export function getCachedSealedDecision(key: string): CardEntry | undefined {
  return cards.peek(key)
}

export function subscribeSealedDecision(key: string, listener: () => void): () => void {
  return cards.subscribe(key, listener)
}

export function requestSealedDecision(
  key: string,
  payload: SealedDecisionWire,
  opts: DecryptMessageOpts
): Promise<CardEntry> {
  return cards.request(key, async () => {
    const content = await tryOpenSealedDecision(payload, opts)
    return content ? { status: "decrypted", value: content } : { status: "failed", value: null }
  })
}

export function getCachedSealedDecisionNote(key: string): NoteEntry | undefined {
  return notes.peek(key)
}

export function subscribeSealedDecisionNote(key: string, listener: () => void): () => void {
  return notes.subscribe(key, listener)
}

export function requestSealedDecisionNote(
  key: string,
  payload: { streamId: string; decisionId: string; decidedBy: string; ciphertext: string; envelope: unknown },
  opts: DecryptMessageOpts
): Promise<NoteEntry> {
  return notes.request(key, async () => {
    const note = await tryOpenSealedDecisionNote(payload, opts)
    return note === null ? { status: "failed", value: null } : { status: "decrypted", value: note }
  })
}

export function primeSealedDecisionNote(key: string, note: string): void {
  notes.prime(key, { status: "decrypted", value: note })
}
