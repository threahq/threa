import { useEffect } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useSocket } from "@/contexts"
import { joinRoomFireAndForget } from "@/lib/socket-room"
import { registerStreamSocketHandlers } from "@/sync/stream-sync"
import { useOptionalSyncEngine } from "@/sync/sync-engine"

export function useStreamSocket(workspaceId: string, streamId: string, options?: { enabled?: boolean }) {
  const shouldSubscribe = options?.enabled ?? true
  const queryClient = useQueryClient()
  const socket = useSocket()
  const syncEngine = useOptionalSyncEngine()

  useEffect(() => {
    if (!socket || !workspaceId || !streamId || !shouldSubscribe) return

    const room = `ws:${workspaceId}:stream:${streamId}`
    const abortController = new AbortController()

    joinRoomFireAndForget(socket, room, abortController.signal, "StreamSocket")

    const eventSource = syncEngine?.getLiveEventSource() ?? socket
    const cleanupHandlers = registerStreamSocketHandlers(eventSource, workspaceId, streamId, queryClient, {
      onSequenceGap: syncEngine
        ? ({ streamId: gapStreamId, afterSequence }) => void syncEngine.backfillStreamGap(gapStreamId, afterSequence)
        : undefined,
      liveWrites: syncEngine?.getLiveWrites(),
    })

    return () => {
      abortController.abort()
      cleanupHandlers()
    }
  }, [socket, workspaceId, streamId, shouldSubscribe, queryClient, syncEngine])
}
