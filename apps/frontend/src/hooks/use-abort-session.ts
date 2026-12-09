import { useCallback } from "react"
import type { Socket } from "socket.io-client"
import { AGENT_SESSION_ABORT_EVENT } from "@threahq/types"

interface AbortAck {
  ok: boolean
  error?: string
}

export function useAbortSession(socket: Socket | null) {
  return useCallback(
    (params: { sessionId: string; workspaceId: string }) => {
      if (!socket) return
      socket.emit(
        AGENT_SESSION_ABORT_EVENT,
        { sessionId: params.sessionId, workspaceId: params.workspaceId },
        (ack: AbortAck | undefined) => {
          if (!ack?.ok) {
            console.warn("[useAbortSession] abort ack:", ack?.error ?? "no ack")
          }
        }
      )
    },
    [socket]
  )
}
