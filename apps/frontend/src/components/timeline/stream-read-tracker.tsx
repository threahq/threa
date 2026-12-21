import { memo } from "react"
import { useAutoMarkAsRead, useLastSeenEvent } from "@/hooks"
import type { UseLastSeenEventOptions } from "@/hooks/use-last-seen-event"
import { useStreamUnreadState } from "@/hooks/use-unread-counts"
import { UnreadJumpControl } from "./jump-controls"

interface StreamReadTrackerProps extends UseLastSeenEventOptions {
  workspaceId: string
  covered: boolean
  bannerAllowed: boolean
  onJumpToFirstUnread: () => void
  onMarkAllRead: () => void
}

export const StreamReadTracker = memo(function StreamReadTracker({
  workspaceId,
  covered,
  bannerAllowed,
  onJumpToFirstUnread,
  onMarkAllRead,
  ...scan
}: StreamReadTrackerProps) {
  const { lastSeenEventId, atLastRow, tailVisible, unreadAboveViewport } = useLastSeenEvent(scan)
  useAutoMarkAsRead(workspaceId, scan.streamId, lastSeenEventId, {
    enabled: scan.enabled,
    covered,
    partial: !atLastRow,
    readPointerEventId: scan.lastReadEventId,
    activityHealEnabled: tailVisible,
  })
  const { unreadCount } = useStreamUnreadState(workspaceId, scan.streamId)

  if (!unreadAboveViewport || unreadCount === 0 || !bannerAllowed) return null
  return (
    <UnreadJumpControl
      unreadCount={unreadCount}
      onJump={onJumpToFirstUnread}
      onDismiss={onMarkAllRead}
      dismissLabel="Mark all read"
    />
  )
})
