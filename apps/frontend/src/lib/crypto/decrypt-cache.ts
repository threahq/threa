import {
  tryDecryptMessagePayload,
  type DecryptedMessageContent,
  type DecryptMessageOpts,
  type SealedFor,
  type SealedMessageEvent,
} from "./message-envelope"
import { createDecryptedCache, type DecryptStatus } from "./decrypted-cache"

export type { DecryptStatus }

export interface DecryptCacheEntry {
  status: DecryptStatus
  value: DecryptedMessageContent | null
}

const cache = createDecryptedCache<DecryptCacheEntry>({
  subscription: "per-key",
  lru: 5_000,
  retryFailed: false,
  pending: () => ({ status: "pending", value: null }),
  skipPrime: (existing) => existing?.status === "decrypted",
})

export function getCachedDecryption(eventId: string): DecryptCacheEntry | undefined {
  return cache.peek(eventId)
}

export function subscribeToDecryption(eventId: string, listener: () => void): () => void {
  return cache.subscribe(eventId, listener)
}

export function subscribeToDecryptions(eventIds: readonly string[], listener: () => void): () => void {
  return cache.subscribeMany(eventIds, listener)
}

export interface RequestDecryptionInput {
  contentMarkdown: string
  envelope: unknown
  ciphertext?: string
  sealedFor: SealedFor | null
}

export function sealedDecryptionInput(sealed: SealedMessageEvent): RequestDecryptionInput {
  return {
    contentMarkdown: sealed.contentMarkdown ?? "",
    envelope: sealed.envelope,
    ciphertext: sealed.ciphertext,
    sealedFor: sealed.sealedFor,
  }
}

async function decryptEntry(payload: RequestDecryptionInput, opts: DecryptMessageOpts): Promise<DecryptCacheEntry> {
  const decrypted = await tryDecryptMessagePayload(payload, opts)
  return decrypted ? { status: "decrypted", value: decrypted } : { status: "failed", value: null }
}

export function requestDecryption(
  eventId: string,
  payload: RequestDecryptionInput,
  opts: DecryptMessageOpts
): Promise<DecryptCacheEntry> {
  return cache.request(eventId, () => decryptEntry(payload, opts))
}

export interface DecryptionRequest {
  eventId: string
  payload: RequestDecryptionInput
}

export function prefetchDecryptions(requests: readonly DecryptionRequest[], opts: DecryptMessageOpts): Promise<void> {
  return cache.requestMany(
    requests.map(({ eventId, payload }) => ({ key: eventId, run: () => decryptEntry(payload, opts) }))
  )
}

export function seedDecryption(eventId: string, content: DecryptedMessageContent): void {
  cache.prime(eventId, { status: "decrypted", value: content })
}

export function replaceDecryption(eventId: string, content: DecryptedMessageContent): void {
  cache.replace(eventId, { status: "decrypted", value: content })
}

export function clearDecryptCache(): void {
  cache.clear()
}
