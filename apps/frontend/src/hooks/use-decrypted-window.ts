import { useEffect, useMemo } from "react"
import type { StreamEvent } from "@threahq/types"
import {
  getCachedDecryption,
  prefetchDecryptions,
  sealedDecryptionInput,
  type DecryptionRequest,
} from "@/lib/crypto/decrypt-cache"
import { pickDecryptStreamFields, resolveDecryptContext } from "@/lib/crypto/decrypt-context"
import { readSealedMessageEvent } from "@/lib/crypto/message-envelope"
import { useE2eSession } from "@/stores/e2e-session-store"
import { useStreamFromStore } from "@/stores/stream-store"
import { useDecryptionsVersion } from "./use-decryptions-version"

interface DecryptedWindow {
  decryptable: boolean
  settled: boolean
}

export function useDecryptedWindow(
  workspaceId: string,
  streamId: string,
  events: StreamEvent[],
  userId: string | null
): DecryptedWindow {
  const session = useE2eSession(workspaceId, userId ?? "")
  const stream = useStreamFromStore(workspaceId, streamId, pickDecryptStreamFields)
  const opts = useMemo(() => {
    const ctx = resolveDecryptContext(workspaceId, streamId, session, stream)
    return ctx.ready ? ctx.opts : null
  }, [workspaceId, streamId, session, stream])

  const requests = useMemo(
    () =>
      events.flatMap((event): DecryptionRequest[] => {
        if (event.streamId !== streamId) return []
        const sealed = readSealedMessageEvent(event)
        return sealed ? [{ eventId: event.id, payload: sealedDecryptionInput(sealed) }] : []
      }),
    [events, streamId]
  )
  const eventIds = useMemo(() => requests.map(({ eventId }) => eventId), [requests])
  useDecryptionsVersion(eventIds)

  useEffect(() => {
    if (!opts || requests.length === 0) return
    void prefetchDecryptions(requests, opts)
  }, [requests, opts])

  return {
    decryptable: opts !== null && requests.length > 0,
    settled: eventIds.every((eventId) => (getCachedDecryption(eventId)?.status ?? "pending") !== "pending"),
  }
}
