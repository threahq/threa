import { tryOpenStreamName, type DecryptMessageOpts } from "./message-envelope"
import { createDecryptedCache, type DecryptStatus } from "./decrypted-cache"
import type { E2eSessionStatus } from "@/stores/e2e-session-store"

const decryptedNameOverlays = new WeakSet<object>()

export function isDecryptedStreamNameOverlay(stream: object): boolean {
  return decryptedNameOverlays.has(stream)
}

interface NameEntry {
  status: DecryptStatus
  value: string | null
}

const cache = createDecryptedCache<NameEntry>({
  subscription: "per-key",
  retryFailed: true,
  pending: () => ({ status: "pending", value: null }),
  skipPrime: (existing, next) => existing?.status === "decrypted" && existing.value === next.value,
})

export function streamNameCacheKey(workspaceId: string, streamId: string, ciphertext: string): string {
  return `${workspaceId}:${streamId}:${ciphertext}`
}

export function subscribeStreamNameCache(listener: () => void): () => void {
  return cache.subscribe(null, listener)
}

export function subscribeStreamName(key: string, listener: () => void): () => void {
  return cache.subscribe(key, listener)
}

export function getStreamNameCacheVersion(): number {
  return cache.getVersion()
}

export function getCachedStreamName(key: string): string | null {
  return cache.peek(key)?.value ?? null
}

function isStreamNamePending(key: string): boolean {
  const entry = cache.peek(key)
  return entry === undefined || entry.status === "pending"
}

export interface SealedNameFields {
  id: string
  e2eEnabled?: boolean
  sealedNameCiphertext?: string | null
}

export function isSealedNamePending(
  workspaceId: string,
  stream: SealedNameFields | null | undefined,
  sessionStatus: E2eSessionStatus
): boolean {
  const ciphertext = stream?.sealedNameCiphertext ?? null
  if (!stream?.e2eEnabled || !stream.id || !ciphertext) return false
  if (sessionStatus === "unknown" || sessionStatus === "unlocking") return true
  if (sessionStatus === "unlocked") return isStreamNamePending(streamNameCacheKey(workspaceId, stream.id, ciphertext))
  return false
}

export interface RequestStreamNameInput {
  ciphertext: string
  envelope: unknown
}

export function requestStreamName(
  key: string,
  payload: RequestStreamNameInput,
  opts: DecryptMessageOpts
): Promise<void> {
  return cache
    .request(key, async () => {
      const decrypted = await tryOpenStreamName({ ciphertext: payload.ciphertext, envelope: payload.envelope }, opts)
      return decrypted == null ? { status: "failed", value: null } : { status: "decrypted", value: decrypted }
    })
    .then(() => {})
}

export function applyDecryptedNameOverlay<
  T extends {
    id: string
    displayName: string | null
    e2eEnabled?: boolean
    sealedNameCiphertext?: string | null
  },
>(workspaceId: string, streams: T[]): T[] {
  let changed = false
  const next = streams.map((stream) => {
    if (!stream.e2eEnabled || !stream.sealedNameCiphertext) return stream
    const decrypted = getCachedStreamName(streamNameCacheKey(workspaceId, stream.id, stream.sealedNameCiphertext))
    if (decrypted == null || decrypted === stream.displayName) return stream
    changed = true
    const overlaid = { ...stream, displayName: decrypted }
    decryptedNameOverlays.add(overlaid)
    return overlaid
  })
  return changed ? next : streams
}

export function clearStreamNameCache(): void {
  cache.clear()
}

export function primeStreamName(key: string, name: string): void {
  cache.prime(key, { status: "decrypted", value: name })
}
