import { useMemo } from "react"
import { useWorkspaceStreamMemberships, useWorkspaceStreams, useWorkspaceUnreadState } from "@/stores/workspace-store"
import { collectSealedStreamIds, hiddenStreamIds, isUtilityStream } from "@/lib/streams"
import { calculateUrgency, isSidebarStreamVisible, isUnreadStream } from "@/components/layout/sidebar/utils"

export function useUnreadStreamCount(workspaceId: string): number {
  return useUnreadStreams(workspaceId).length
}

export function useUnreadStreams(workspaceId: string) {
  const allStreams = useWorkspaceStreams(workspaceId)
  const memberships = useWorkspaceStreamMemberships(workspaceId)
  const unreadState = useWorkspaceUnreadState(workspaceId)

  return useMemo(() => {
    const streams = allStreams.filter((stream) => !isUtilityStream(stream))
    const memberIds = new Set(memberships.map((m) => m.streamId))
    const sealed = collectSealedStreamIds(streams)
    const hidden = hiddenStreamIds(streams)
    const muted = new Set(unreadState?.mutedStreamIds ?? [])
    const unreadCounts = unreadState?.unreadCounts ?? {}
    const mentionCounts = unreadState?.mentionCounts ?? {}
    const activityCounts = unreadState?.activityCounts ?? {}
    return streams.filter((stream) => {
      if (!isSidebarStreamVisible(stream, memberIds, sealed, hidden)) return false
      const unread = unreadCounts[stream.id] ?? 0
      const urgency = calculateUrgency(
        stream,
        unread,
        mentionCounts[stream.id] ?? 0,
        muted.has(stream.id),
        activityCounts[stream.id] ?? 0
      )
      return isUnreadStream({ urgency }, unread)
    })
  }, [allStreams, memberships, unreadState])
}
