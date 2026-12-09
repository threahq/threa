import { workspaceScopedKey } from "./workspace-scoped-key"

const STREAM_TAG_PREFIX = "stream_"
const MENTION_TAG_SUFFIX = ":mention"

export interface DisplayedNotification {
  tag: string
  workspaceId: string | undefined
}

export function selectStaleStreamTags(
  notifications: readonly DisplayedNotification[],
  workspaceId: string,
  unreadStreamIds: ReadonlySet<string>
): string[] {
  const streamTagPrefix = workspaceScopedKey(workspaceId, STREAM_TAG_PREFIX)
  const unreadStreamKeys = new Set([...unreadStreamIds].map((streamId) => workspaceScopedKey(workspaceId, streamId)))
  return notifications
    .filter((notification) => {
      if (notification.workspaceId !== workspaceId) return false
      const { tag } = notification
      if (!tag.startsWith(streamTagPrefix)) return false
      const streamKey = tag.endsWith(MENTION_TAG_SUFFIX) ? tag.slice(0, -MENTION_TAG_SUFFIX.length) : tag
      return !unreadStreamKeys.has(streamKey)
    })
    .map((notification) => notification.tag)
}

export async function sweepStaleStreamNotifications(
  workspaceId: string,
  unreadStreamIds: ReadonlySet<string>
): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return
  try {
    const registration = await navigator.serviceWorker.ready
    const notifications = await registration.getNotifications()
    const entries = notifications.map((notification) => ({
      tag: notification.tag,
      workspaceId: (notification.data as { workspaceId?: string } | null)?.workspaceId,
    }))
    const stale = new Set(selectStaleStreamTags(entries, workspaceId, unreadStreamIds))
    for (const notification of notifications) {
      if (stale.has(notification.tag)) notification.close()
    }
  } catch {}
}
