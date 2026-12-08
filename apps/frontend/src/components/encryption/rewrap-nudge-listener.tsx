import { useEffect, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type { E2eRewrapNeededPayload } from "@threahq/types"
import { useSocket } from "@/contexts"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { useE2eSession } from "@/stores/e2e-session-store"
import { reviveStaleActorWraps } from "@/lib/crypto/stream-key-cache"
import { e2eKeyWrapKeys } from "./stream-encryption-affordance"

/**
 * Workspace-level heal for the proactive re-wrap nudge. The backend fires
 * `e2e:rewrap_needed` at an E2E scratchpad owner when an agent there holds a
 * live key that no wrap addresses — a turn already parked for want of one, or a
 * bot runtime registering a key it has never held. Only the owner's unlocked
 * device can re-wrap: neither the enclave nor a bot can seal the stream key to
 * itself (INV-E7). The per-stream affordance only heals the stream the owner has
 * open; this lifts that to the workspace so a scratchpad the owner *isn't*
 * looking at still resolves the moment the signal lands, without waiting for
 * them to open it. A locked session can't re-wrap: this listener drops the
 * event, and the per-stream affordance only heals once the owner actually opens
 * that stream — so an owner who unlocks without visiting it relies on the
 * backend re-emitting the nudge (every `REWRAP_SOCKET_REEMIT_MS`) to a
 * now-unlocked tab. The graced web-push is the offline owner's path back.
 *
 * Side-effect only; renders nothing. Mounted once per workspace inside the
 * socket + E2E-session providers.
 */
export function RewrapNudgeListener({ workspaceId }: { workspaceId: string }): null {
  const socket = useSocket()
  const userId = useWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, userId ?? "")
  const queryClient = useQueryClient()

  // The signal is rare and the session changes often; keep the handler stable
  // and read the current session through a ref so an unlock/lock doesn't churn
  // the socket subscription.
  const stateRef = useRef({ userId, session, queryClient })
  stateRef.current = { userId, session, queryClient }

  useEffect(() => {
    if (!socket) return

    const handle = (payload: E2eRewrapNeededPayload) => {
      const { userId, session, queryClient } = stateRef.current
      if (payload.workspaceId !== workspaceId || payload.targetUserId !== userId || !userId) return
      // Only an unlocked owner can re-wrap; a locked session heals on its next
      // unlock via the per-stream affordance.
      if (session.status !== "unlocked" || !session.keyId || !session.privateKey) return

      void reviveStaleActorWraps({
        workspaceId,
        streamId: payload.rootStreamId,
        userId,
        ownerKeyId: session.keyId,
        ownerPrivateKey: session.privateKey,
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
