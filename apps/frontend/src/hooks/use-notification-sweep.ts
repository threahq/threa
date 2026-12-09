import { useEffect } from "react"
import { useCachedWorkspaceBootstrap } from "./use-workspaces"
import { sweepStaleStreamNotifications } from "@/lib/notification-sweep"
import { workspaceHydrationFallback, type CacheReadableWorkspaceBootstrap } from "@/sync/bootstrap-contract"

export function useNotificationSweep(workspaceId: string): void {
  const unreadSignature = useCachedWorkspaceBootstrap(workspaceId, selectUnreadSignature)

  useEffect(() => {
    if (unreadSignature === null) return
    const unreadStreamIds = new Set(unreadSignature.split(" ").filter(Boolean))
    void sweepStaleStreamNotifications(workspaceId, unreadStreamIds)
  }, [workspaceId, unreadSignature])
}

const selectUnreadSignature = workspaceHydrationFallback(["unreadCounts", "unreadActivities"], buildUnreadSignature)

function buildUnreadSignature(bootstrap: CacheReadableWorkspaceBootstrap<"unreadCounts" | "unreadActivities">): string {
  const unread = new Set<string>()
  for (const [streamId, count] of Object.entries(bootstrap.unreadCounts ?? {})) {
    if (count > 0) unread.add(streamId)
  }
  for (const activity of bootstrap.unreadActivities ?? []) {
    if (activity.streamId) unread.add(activity.streamId)
  }
  return [...unread].sort().join(" ")
}
