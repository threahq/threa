import { useEffect, useMemo, useSyncExternalStore } from "react"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { useE2eSession } from "@/stores/e2e-session-store"
import { resolveDecryptContext } from "@/lib/crypto/decrypt-context"
import {
  getCachedStreamName,
  getStreamNameCacheVersion,
  isSealedNamePending,
  requestStreamName,
  streamNameCacheKey,
  subscribeStreamNameCache,
  type SealedNameFields,
} from "@/lib/crypto/stream-name-cache"

interface SealedNameStream extends SealedNameFields {
  sealedNameEnvelope?: unknown
  /** The root whose SSK seals this name; a scratchpad is its own root. */
  rootStreamId: string | null
}

/**
 * The decrypted display name for an E2E stream when the viewer is unlocked, else
 * null. The plaintext `displayName` is server-mutable; the sealed name is
 * AAD-bound to its stream (see `buildNameAad`), so preferring the decrypted copy
 * for an unlocked stream means a malicious server can't silently relabel what the
 * user sees. Returns null for plaintext streams, a locked session, a missing
 * sealed name, or any decrypt failure — callers fall back to the plaintext label
 * (which is also what a locked session shows).
 *
 * Reads the shared `stream-name-cache` (the single decrypt authority), so the
 * open-stream header and the list-surface overlay never drift. Keying the cache
 * on the ciphertext makes the lookup self-guarding: a previous stream's name or
 * a pre-rename name maps to a different key, so it can never flash before the
 * current name's async decrypt resolves.
 */
export function useDecryptedStreamName(
  workspaceId: string,
  stream: SealedNameStream | null | undefined
): string | null {
  const userId = useWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, userId ?? "")
  const version = useSyncExternalStore(subscribeStreamNameCache, getStreamNameCacheVersion, getStreamNameCacheVersion)

  const streamId = stream?.id
  const e2eEnabled = stream?.e2eEnabled ?? false
  const ciphertext = stream?.sealedNameCiphertext ?? null
  const envelope = stream?.sealedNameEnvelope ?? null
  const rootStreamId = stream?.rootStreamId ?? null
  const unlocked = session.status === "unlocked"
  const keyId = session.keyId
  const privateKey = session.privateKey

  const key = e2eEnabled && streamId && ciphertext ? streamNameCacheKey(workspaceId, streamId, ciphertext) : null

  useEffect(() => {
    if (!key || !streamId || !ciphertext || !envelope) return
    const ctx = resolveDecryptContext(workspaceId, streamId, session, { rootStreamId })
    if (ctx.ready) requestStreamName(key, { ciphertext, envelope }, ctx.opts)
  }, [key, streamId, ciphertext, envelope, rootStreamId, unlocked, keyId, privateKey, workspaceId])

  return useMemo(
    () => (key && unlocked ? getCachedStreamName(key) : null),
    // `version` re-reads the cache when a decrypt lands; the rest key the lookup.
    [key, unlocked, version]
  )
}

/**
 * The single session-aware authority for "is this sealed E2E name still
 * resolving". Wires the session and the name-cache version subscription once and
 * returns a resolver bound to them; recompute is driven by the session flipping
 * and by a decrypt landing (or the cache clearing on lock). Every surface that
 * needs the loading state — the open-stream header, the sidebar's stream-list
 * builder, the coordinated-loading reveal gate — calls this instead of
 * re-deriving the `useE2eSession` + cache-subscription pairing, which is the
 * recurring "fix one surface, miss another" drift. List surfaces apply the
 * resolver across their rows (`.map`/`.some`); a single-stream surface calls
 * {@link useStreamNameDecrypting}.
 */
export function useSealedNamePendingResolver(
  workspaceId: string
): (stream: SealedNameFields | null | undefined) => boolean {
  const userId = useWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, userId ?? "")
  // `version` re-binds the resolver when a decrypt settles (including a failure,
  // which leaves the overlaid row unchanged) or the cache clears on lock.
  const version = useSyncExternalStore(subscribeStreamNameCache, getStreamNameCacheVersion, getStreamNameCacheVersion)

  return useMemo(
    () => (stream: SealedNameFields | null | undefined) => isSealedNamePending(workspaceId, stream, session.status),
    [workspaceId, session.status, version]
  )
}

/**
 * Loading state for a single open stream's sealed name (the header), routed
 * through the same {@link useSealedNamePendingResolver} authority the list
 * surfaces use, so loader and label never drift.
 */
export function useStreamNameDecrypting(workspaceId: string, stream: SealedNameFields | null | undefined): boolean {
  const resolve = useSealedNamePendingResolver(workspaceId)
  return resolve(stream)
}
