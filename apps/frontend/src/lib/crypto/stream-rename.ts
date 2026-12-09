import { getE2eSessionState } from "@/stores/e2e-session-store"
import { sealStreamName } from "@/lib/crypto/message-envelope"
import { resolveCurrentStreamKey } from "@/lib/crypto/stream-key-cache"
import { primeStreamName, streamNameCacheKey } from "@/lib/crypto/stream-name-cache"

export interface SealedNameFields {
  sealedNameCiphertext: string
  sealedNameEnvelope: unknown
}

export class StreamNameSealUnavailableError extends Error {
  constructor(public readonly reason: "locked" | "no-stream-key") {
    super(`Cannot seal stream name: ${reason}`)
    this.name = "StreamNameSealUnavailableError"
  }
}

export async function sealStreamRename(params: {
  workspaceId: string
  streamId: string
  userId: string
  name: string
  refreshCurrentKey?: boolean
}): Promise<SealedNameFields> {
  const { workspaceId, streamId, userId, name } = params
  const session = getE2eSessionState(workspaceId, userId)
  if (session.status !== "unlocked" || !session.privateKey || !session.keyId) {
    throw new StreamNameSealUnavailableError("locked")
  }
  const streamKey = await resolveCurrentStreamKey(
    {
      workspaceId,
      streamId,
      recipientKeyId: session.keyId,
      privateKey: session.privateKey,
    },
    { refresh: params.refreshCurrentKey }
  )
  if (!streamKey) {
    throw new StreamNameSealUnavailableError("no-stream-key")
  }
  const sealed = await sealStreamName({
    name,
    streamId,
    ssk: streamKey.key,
    keyGeneration: streamKey.keyGeneration,
  })
  primeStreamName(streamNameCacheKey(workspaceId, streamId, sealed.ciphertext), name)
  return { sealedNameCiphertext: sealed.ciphertext, sealedNameEnvelope: sealed.envelope }
}
