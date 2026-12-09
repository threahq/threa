import { useEffect } from "react"
import { useParams } from "react-router-dom"
import { useAccountScopeOptional } from "@/auth/account-scope"
import { SW_MSG_QUEUE_BOOTSTRAP_SYNC } from "@/lib/sw-messages"

export function useBackgroundBootstrapSync(): void {
  const { workspaceId, streamId } = useParams<{ workspaceId: string; streamId?: string }>()
  const workosUserId = useAccountScopeOptional()?.activeWorkosUserId ?? null

  useEffect(() => {
    if (!workspaceId) return

    const onVisibilityChange = () => {
      if (document.visibilityState !== "hidden") return
      const sw = navigator.serviceWorker?.controller
      if (!sw) return
      sw.postMessage({
        type: SW_MSG_QUEUE_BOOTSTRAP_SYNC,
        workspaceId,
        streamId: streamId ?? null,
        workosUserId,
      })
    }

    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => document.removeEventListener("visibilitychange", onVisibilityChange)
  }, [workspaceId, streamId, workosUserId])
}
