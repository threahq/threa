import { useEffect } from "react"
import { linkFaviconHost } from "@threahq/types"
import { useSocket, useSocketReconnectCount } from "@/contexts"
import { refreshLinkFavicons } from "@/lib/link-favicons"
import type { LinkPreviewReadyPayload } from "@/sync/stream-sync"

interface LinkFaviconReadyPayload {
  workspaceId: string
  host: string
}

export function useLinkFaviconAnnouncements(workspaceId: string): void {
  const socket = useSocket()
  const reconnectCount = useSocketReconnectCount()

  useEffect(() => {
    if (!socket) return
    const onPreviewReady = (payload: LinkPreviewReadyPayload) => {
      if (payload.workspaceId !== workspaceId) return
      const hosts = payload.previews.flatMap((preview) => {
        const host = preview.faviconUrl ? linkFaviconHost(preview.url) : null
        return host ? [host] : []
      })
      if (hosts.length > 0) refreshLinkFavicons(workspaceId, hosts)
    }
    const onFaviconReady = (payload: LinkFaviconReadyPayload) => {
      if (payload.workspaceId === workspaceId) refreshLinkFavicons(workspaceId, [payload.host])
    }
    socket.on("link_preview:ready", onPreviewReady)
    socket.on("link_favicon:ready", onFaviconReady)
    return () => {
      socket.off("link_preview:ready", onPreviewReady)
      socket.off("link_favicon:ready", onFaviconReady)
    }
  }, [socket, workspaceId])

  useEffect(() => {
    refreshLinkFavicons(workspaceId, null)
  }, [workspaceId, reconnectCount])
}
