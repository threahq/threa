import { useMemo } from "react"
import type { NotificationLevel, Stream } from "@threahq/types"
import {
  useWorkspaceStreamIndex,
  useWorkspaceStreamMemberships,
  useWorkspaceUnreadState,
  type CachedUnreadState,
} from "@/stores/workspace-store"
import { inheritedNotificationLevel } from "@/sync/muted-streams"

export interface InheritedStreamLevel {
  level: NotificationLevel
  fromStreamId: string | null
}

const pickMutedStreamIds = (state: CachedUnreadState) => state.mutedStreamIds

export function useInheritedNotificationLevel(
  workspaceId: string,
  stream: Pick<Stream, "type" | "parentStreamId"> & { id?: string }
): InheritedStreamLevel {
  const streams = useWorkspaceStreamIndex(workspaceId)
  const memberships = useWorkspaceStreamMemberships(workspaceId)
  const mutedStreamIds = useWorkspaceUnreadState(workspaceId, pickMutedStreamIds)
  const { id, type, parentStreamId } = stream
  return useMemo(() => {
    const levels = new Map(memberships.map((row) => [row.streamId, row.notificationLevel]))
    const { level, from } = inheritedNotificationLevel(
      { id, type, parentStreamId },
      { streams, levels },
      mutedStreamIds ? new Set(mutedStreamIds) : undefined
    )
    return { level, fromStreamId: from?.streamId ?? null }
  }, [id, type, parentStreamId, streams, memberships, mutedStreamIds])
}
