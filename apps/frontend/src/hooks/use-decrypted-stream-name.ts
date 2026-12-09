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
  rootStreamId: string | null
}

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

  return useMemo(() => (key && unlocked ? getCachedStreamName(key) : null), [key, unlocked, version])
}

export function useSealedNamePendingResolver(
  workspaceId: string
): (stream: SealedNameFields | null | undefined) => boolean {
  const userId = useWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, userId ?? "")
  const version = useSyncExternalStore(subscribeStreamNameCache, getStreamNameCacheVersion, getStreamNameCacheVersion)

  return useMemo(
    () => (stream: SealedNameFields | null | undefined) => isSealedNamePending(workspaceId, stream, session.status),
    [workspaceId, session.status, version]
  )
}

export function useStreamNameDecrypting(workspaceId: string, stream: SealedNameFields | null | undefined): boolean {
  const resolve = useSealedNamePendingResolver(workspaceId)
  return resolve(stream)
}
