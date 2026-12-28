import { useMemo } from "react"
import { useWorkspaceStreamMemberships, useWorkspaceStreams, useWorkspaceUnreadState } from "@/stores/workspace-store"
import { collectSealedStreamIds, hiddenStreamIds, isUtilityStream } from "@/lib/streams"
import { calculateUrgency, isSidebarStreamVisible, isUnreadStream } from "@/components/layout/sidebar/utils"

export function useUnreadStreamCount(workspaceId: string): number {
  return useUnreadRootStreams(workspaceId).length
}

export function useUnreadRootStreams(workspaceId: string) {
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
    const unreadRootIds = new Set<string>()
    for (const stream of streams) {
      if (!isSidebarStreamVisible(stream, memberIds, sealed, hidden)) continue
      const unread = unreadCounts[stream.id] ?? 0
      const urgency = calculateUrgency(
        stream,
        unread,
        mentionCounts[stream.id] ?? 0,
        muted.has(stream.id),
        activityCounts[stream.id] ?? 0
      )
      if (isUnreadStream({ urgency }, unread)) unreadRootIds.add(stream.rootStreamId ?? stream.id)
    }
    return streams.filter((stream) => unreadRootIds.has(stream.id))
  }, [allStreams, memberships, unreadState])
}
