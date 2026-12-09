import { useEffect } from "react"
import { useCachedWorkspaceBootstrap } from "./use-workspaces"
import { sweepStaleStreamNotifications } from "@/lib/notification-sweep"
import { workspaceHydrationFallback, type CacheReadableWorkspaceBootstrap } from "@/sync/bootstrap-contract"

/**
 * Closes stale OS notifications once the workspace bootstrap knows what is
 * unread — the closed-app counterpart of the socket clear fast-path (see
 * lib/notification-sweep.ts for why no push-based clear exists).
 *
 * Safe against stale data by construction: the bootstrap query cache is
 * in-memory (IDB hydration goes to Dexie, not this query) — seeded by this
 * page load's network fetch, then patched by socket writes and by reconnect
 * catch-up, which flushes atomically behind the sync engine's event gate. The
 * keep-set can briefly lag the server but never reflects a previous session,
 * and a stream read elsewhere sweeps promptly via the same cache writes.
 */
export function useNotificationSweep(workspaceId: string): void {
  // Select the unread-stream signature, not the data: bootstrap cache writes
  // happen on every message, and only changes to WHAT is unread can make a
  // displayed notification stale.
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
  // Activity rows (mentions, reactions, fired reminders) keep a stream's
  // notification alive even when its message watermark is caught up.
  for (const activity of bootstrap.unreadActivities ?? []) {
    if (activity.streamId) unread.add(activity.streamId)
  }
  return [...unread].sort().join(" ")
}
