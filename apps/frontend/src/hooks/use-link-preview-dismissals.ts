import { useEffect, useRef } from "react"
import { useSocket } from "@/contexts"
import { useOptionalSyncEngine } from "@/sync/sync-engine"

type DismissalHandler = (linkPreviewId: string) => void

interface LinkPreviewDismissedPayload {
  messageId: string
  linkPreviewId: string
}

export function useLinkPreviewDismissal(messageId: string, onDismissed: DismissalHandler) {
  const socket = useSocket()
  const syncEngine = useOptionalSyncEngine()
  const handlerRef = useRef(onDismissed)
  handlerRef.current = onDismissed

  useEffect(() => {
    const eventSource = syncEngine?.getLiveEventSource() ?? socket
    if (!eventSource) return

    const handler = (payload: LinkPreviewDismissedPayload) => {
      if (payload.messageId === messageId) handlerRef.current(payload.linkPreviewId)
    }
    eventSource.on("link_preview:dismissed", handler)
    return () => {
      eventSource.off("link_preview:dismissed", handler)
    }
  }, [socket, syncEngine, messageId])
}
