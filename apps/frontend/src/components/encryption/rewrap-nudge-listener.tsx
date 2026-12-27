import { useEffect, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type { E2eRewrapNeededPayload } from "@threahq/types"
import { useSocket } from "@/contexts"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { useE2eSession } from "@/stores/e2e-session-store"
import { reviveStaleActorWraps } from "@/lib/crypto/stream-key-cache"
import { e2eKeyWrapKeys } from "./stream-encryption-affordance"

export function RewrapNudgeListener({ workspaceId }: { workspaceId: string }): null {
  const socket = useSocket()
  const userId = useWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, userId ?? "")
  const queryClient = useQueryClient()

  const stateRef = useRef({ userId, session, queryClient })
  stateRef.current = { userId, session, queryClient }

  useEffect(() => {
    if (!socket) return

    const handle = (payload: E2eRewrapNeededPayload) => {
      const { userId, session, queryClient } = stateRef.current
      if (payload.workspaceId !== workspaceId || payload.targetUserId !== userId || !userId) return
      if (session.status !== "unlocked" || !session.keyId || !session.privateKey) return

      void reviveStaleActorWraps({
        workspaceId,
        streamId: payload.rootStreamId,
        userId,
        ownerKeyId: session.keyId,
        ownerPrivateKey: session.privateKey,
        refresh: true,
      })
        .then((result) => {
          if (result === "revived") {
            queryClient.invalidateQueries({ queryKey: e2eKeyWrapKeys.list(workspaceId, payload.rootStreamId) })
          }
        })
        .catch((err) => {
          console.error("Failed to revive stale actor wraps from nudge", err)
        })
    }

    // INV-53-allow: the backend re-emits the nudge every REWRAP_SOCKET_REEMIT_MS until the owner re-wraps, and a locked session heals on its next unlock
    socket.on("e2e:rewrap_needed", handle)
    return () => {
      socket.off("e2e:rewrap_needed", handle)
    }
  }, [socket, workspaceId])

  return null
}
