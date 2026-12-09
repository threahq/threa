import { useMemo } from "react"
import { StreamTypes, type StreamType, streamTypeCapabilities } from "@threahq/types"
import {
  useWorkspaceStreams,
  useWorkspaceStreamMemberships,
  useWorkspaceUnreadState,
  type CachedStream,
} from "@/stores/workspace-store"
import { calculateUrgency } from "@/components/layout/sidebar/utils"
import { canReadThroughRoot, collectSealedStreamIds, isHiddenStreamType } from "@/lib/streams"
import { scoreStreamMatch, compareStreamEntries, type SortableEntry, type StreamSortMode } from "@/lib/stream-sort"

const EMPTY_COUNTS: Record<string, number> = Object.freeze({}) as Record<string, number>

export interface StreamPickerGroupsOptions {
  search: string
  sortMode: StreamSortMode
  filter?: (stream: CachedStream) => boolean
  includeDocHosts?: boolean
}

export function useStreamPickerGroups(
  workspaceId: string,
  { search, sortMode, filter, includeDocHosts = false }: StreamPickerGroupsOptions
): Map<StreamType, SortableEntry<CachedStream>[]> {
  const streams = useWorkspaceStreams(workspaceId)
  const memberships = useWorkspaceStreamMemberships(workspaceId)
  const unreadState = useWorkspaceUnreadState(workspaceId)
  const unreadCounts = unreadState?.unreadCounts ?? EMPTY_COUNTS
  const mentionCounts = unreadState?.mentionCounts ?? EMPTY_COUNTS
  const activityCounts = unreadState?.activityCounts ?? EMPTY_COUNTS
  const mutedStreamIds = useMemo(() => new Set(unreadState?.mutedStreamIds ?? []), [unreadState?.mutedStreamIds])
  const sealedStreamIds = useMemo(() => collectSealedStreamIds(streams), [streams])

  const memberStreamIds = useMemo(() => {
    const ids = new Set<string>()
    for (const m of memberships) ids.add(m.streamId)
    return ids
  }, [memberships])

  return useMemo(() => {
    const lower = search.toLowerCase()
    const isSearching = lower.length > 0
    const streamsById = new Map(streams.map((stream) => [stream.id, stream]))

    const matchable = streams.filter((s) => {
      if (sealedStreamIds.has(s.id)) return false
      if (s.type === StreamTypes.DOC) {
        if (!includeDocHosts) return false
        if (s.parentStreamId && !(s.rootStreamId && streamsById.has(s.rootStreamId))) return false
      } else {
        if (s.rootStreamId || s.type === StreamTypes.THREAD || isHiddenStreamType(s)) return false
        if (streamTypeCapabilities(s.type).messagesReadOnly) return false
      }
      if (!canReadThroughRoot(s, streamsById, memberStreamIds)) return false
      return filter ? filter(s) : true
    })

    const enriched = matchable
      .map((stream) => {
        const unreadCount = unreadCounts[stream.id] ?? 0
        const mentionCount = mentionCounts[stream.id] ?? 0
        const activityCount = activityCounts[stream.id] ?? 0
        const isMuted = mutedStreamIds.has(stream.id)
        const urgency = calculateUrgency(stream, unreadCount, mentionCount, isMuted, activityCount)
        return { stream, score: scoreStreamMatch(stream, lower), urgency }
      })
      .filter(({ score }) => score !== Infinity)

    const byType = new Map<StreamType, SortableEntry<CachedStream>[]>()
    for (const entry of enriched) {
      const list = byType.get(entry.stream.type) ?? []
      list.push(entry)
      byType.set(entry.stream.type, list)
    }
    for (const [, list] of byType) {
      list.sort((a, b) => compareStreamEntries(a, b, { isSearching, mode: sortMode }))
    }
    return byType
  }, [
    streams,
    sealedStreamIds,
    memberStreamIds,
    search,
    sortMode,
    filter,
    includeDocHosts,
    unreadCounts,
    mentionCounts,
    activityCounts,
    mutedStreamIds,
  ])
}
