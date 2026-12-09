import { useEffect, useMemo } from "react"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { useE2eSession } from "@/stores/e2e-session-store"
import { useWorkspaceStreamsRaw } from "@/stores/workspace-store"
import { requestStreamName, streamNameCacheKey } from "@/lib/crypto/stream-name-cache"
import { resolveDecryptContext } from "@/lib/crypto/decrypt-context"

export function useDecryptStreamNames(workspaceId: string): void {
  const userId = useWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, userId ?? "")
  const streams = useWorkspaceStreamsRaw(workspaceId)

  const unlocked = session.status === "unlocked"
  const keyId = session.keyId
  const privateKey = session.privateKey

  const targets = useMemo(
    () =>
      streams
        .filter((stream) => stream.e2eEnabled && stream.sealedNameCiphertext && stream.sealedNameEnvelope)
        .map((stream) => ({
          id: stream.id,
          rootStreamId: stream.rootStreamId,
          ciphertext: stream.sealedNameCiphertext as string,
          envelope: stream.sealedNameEnvelope,
        })),
    [streams]
  )

  useEffect(() => {
    for (const target of targets) {
      const ctx = resolveDecryptContext(workspaceId, target.id, session, target)
      if (!ctx.ready) return
      requestStreamName(
        streamNameCacheKey(workspaceId, target.id, target.ciphertext),
        { ciphertext: target.ciphertext, envelope: target.envelope },
        ctx.opts
      )
    }
  }, [targets, unlocked, keyId, privateKey, workspaceId])
}
