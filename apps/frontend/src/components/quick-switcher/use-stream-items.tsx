import { useState, useMemo, useCallback } from "react"
import { ChannelIcon, Plus, Archive } from "@/components/icons"
import { StreamTypes, draftStreamScope, getAvatarUrl, isOpenVisibility } from "@threahq/types"
import type { Stream, StreamType } from "@threahq/types"
import { collectSealedStreamIds, getStreamName, resolveDmDisplayName, streamLabel } from "@/lib/streams"
import { STREAM_ICONS } from "@/lib/stream-visuals"
import { createDmDraftId, useArchivedStreams, useUnreadCounts, useActivityCounts } from "@/hooks"
import { isPickableUser, useWorkspaceUnreadState, type CachedUnreadState } from "@/stores/workspace-store"
import { asideHostKey, openAside } from "@/stores/aside-store"
import { Button } from "@/components/ui/button"
import { RemovableValue } from "@/components/ui/removable-value"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { calculateUrgency } from "@/components/layout/sidebar/utils"
import { useStreamPick } from "@/components/layout/sidebar/stream-pick"
import { isToleranceMatch, scoreMatch } from "@/lib/match-score"
import { useGuestDmOpen } from "@/lib/use-guest-dm-open"
import { compareStreamEntries, scoreStreamMatch } from "@/lib/stream-sort"
import { STREAM_FILTER_TYPE_OPTIONS } from "@/components/editor/triggers/filter-type-extension"
import { FilterSelect } from "./filter-select"
import {
  parseSearchQuery,
  removeFilterFromQuery,
  addFilterToQuery,
  getFilterLabel,
  type FilterType,
} from "@/lib/search-query-parser"
import type { ModeContext, ModeResult, QuickSwitcherItem, WorkspaceStream } from "./types"

const FILTER_TYPES: { type: FilterType; label: string; icon: React.ReactNode }[] = [
  { type: "type", label: "Stream type", icon: <ChannelIcon className="h-4 w-4" /> },
  { type: "status", label: "Status", icon: <Archive className="h-4 w-4" /> },
]

const STREAM_TYPE_OPTIONS: { value: StreamType; label: string }[] = STREAM_FILTER_TYPE_OPTIONS.map(
  ({ value, label }) => ({
    value,
    label,
  })
)

const ARCHIVE_STATUS_OPTIONS: { value: "active" | "archived"; label: string }[] = [
  { value: "active", label: "Active" },
  { value: "archived", label: "Archived" },
]

type StreamLike = Stream & { lastMessagePreview?: WorkspaceStream["lastMessagePreview"] }

const pickMutedStreamIds = (state: CachedUnreadState) => ({ mutedStreamIds: state.mutedStreamIds })

function getStreamTypeLabel(type: StreamType): string {
  switch (type) {
    case StreamTypes.SCRATCHPAD:
      return "Scratchpad"
    case StreamTypes.CHANNEL:
      return "Channel"
    case StreamTypes.DM:
      return "Direct Message"
    case StreamTypes.SYSTEM:
      return "System"
    case StreamTypes.THREAD:
      return "Thread"
    case StreamTypes.ASIDE:
      return "Aside"
    case StreamTypes.DOC:
      return "Doc"
    default:
      return type
  }
}

export interface StreamModeResult extends ModeResult {
  searchText: string
  hasFilters: boolean
  hasRealMatch: boolean
}

export function useStreamItems(context: ModeContext): StreamModeResult {
  const {
    streams: activeStreams,
    streamMemberships,
    users,
    currentUserId,
    dmPeers,
    query,
    onQueryChange,
    workspaceId,
    navigate,
    closeDialog,
  } = context

  const pick = useStreamPick()
  const { getUnreadCount } = useUnreadCounts(workspaceId)
  const { getMentionCount, getActivityCount } = useActivityCounts(workspaceId)
  const unreadState = useWorkspaceUnreadState(workspaceId, pickMutedStreamIds)
  const guestDmOpen = useGuestDmOpen(workspaceId)
  const mutedStreamIds = useMemo(() => new Set(unreadState?.mutedStreamIds ?? []), [unreadState?.mutedStreamIds])

  const memberStreamIds = useMemo(() => {
    const ids = new Set<string>()
    for (const m of streamMemberships) ids.add(m.streamId)
    return ids
  }, [streamMemberships])

  const [addingFilter, setAddingFilter] = useState<FilterType | null>(null)

  const { filters: parsedFilters, text: searchText } = useMemo(() => parseSearchQuery(query), [query])

  const statusFilters = useMemo(
    () => parsedFilters.filter((f) => f.type === "status").map((f) => f.value),
    [parsedFilters]
  )

  const typeFilters = useMemo(
    () => parsedFilters.filter((f) => f.type === "type").map((f) => f.value as StreamType),
    [parsedFilters]
  )

  const showArchived = statusFilters.includes("archived")
  const showActive = statusFilters.length === 0 || statusFilters.includes("active")

  const { data: archivedStreams, isLoading: isLoadingArchived } = useArchivedStreams(workspaceId, {
    enabled: showArchived,
  })

  const handleAddFilter = (type: FilterType) => {
    setAddingFilter(type)
  }

  const handleFilterSelect = (value: string, _label: string) => {
    if (!addingFilter) return
    const newQuery = addFilterToQuery(query, addingFilter, value)
    onQueryChange(newQuery + " ")
    setAddingFilter(null)
  }

  const handleRemoveFilter = (index: number) => {
    const newQuery = removeFilterFromQuery(query, index)
    onQueryChange(newQuery)
  }

  const closeFilterSelect = useCallback(() => {
    setAddingFilter(null)
  }, [])

  const getFilterIcon = (type: FilterType) => {
    const filterType = FILTER_TYPES.find((f) => f.type === type)
    return filterType?.icon ?? null
  }

  const { items, hasRealMatch } = useMemo(() => {
    const lowerQuery = searchText.toLowerCase()
    const usersById = new Map((users ?? []).map((workspaceUser) => [workspaceUser.id, workspaceUser]))
    const dmPeerByStreamId = new Map((dmPeers ?? []).map((peer) => [peer.streamId, peer.userId]))

    const allStreams: StreamLike[] = [
      ...(showActive ? activeStreams.filter((s) => !s.archivedAt) : []),
      ...(showArchived && archivedStreams ? archivedStreams : []),
    ]

    const isSearching = searchText.length > 0

    const wantsThreads = isSearching || typeFilters.includes(StreamTypes.THREAD)
    const wantsDocs = isSearching || typeFilters.includes(StreamTypes.DOC)
    const hiddenRootIds = new Set(
      activeStreams.filter((s) => s.type === StreamTypes.ASIDE && s.createdBy !== currentUserId).map((s) => s.id)
    )
    const isSearchableThread = (s: StreamLike) =>
      wantsThreads && getStreamName(s) != null && !hiddenRootIds.has(s.rootStreamId ?? s.id)
    const sealedIds = wantsDocs ? collectSealedStreamIds(activeStreams) : new Set<string>()
    const isSearchableDoc = (s: StreamLike) =>
      wantsDocs && getStreamName(s) != null && (s.archivedAt != null || !sealedIds.has(s.id))

    let filteredStreams = allStreams.filter(
      (s) =>
        s.type === StreamTypes.SCRATCHPAD ||
        s.type === StreamTypes.CHANNEL ||
        s.type === StreamTypes.DM ||
        s.type === StreamTypes.SYSTEM ||
        (s.type === StreamTypes.ASIDE && s.createdBy === currentUserId) ||
        (s.type === StreamTypes.THREAD && isSearchableThread(s)) ||
        (s.type === StreamTypes.DOC && isSearchableDoc(s))
    )

    if (typeFilters.length > 0) {
      filteredStreams = filteredStreams.filter((s) => typeFilters.includes(s.type))
    }

    const streamsById = new Map(allStreams.map((s) => [s.id, s]))
    const parentLabelFor = (stream: StreamLike): string | null => {
      const parent = stream.parentStreamId ? streamsById.get(stream.parentStreamId) : undefined
      if (!parent) return null
      return resolveDmDisplayName(parent.id, users ?? [], dmPeers ?? []) ?? streamLabel(parent)
    }

    const enriched = filteredStreams
      .map((stream) => ({ stream, score: scoreStreamMatch(stream, lowerQuery) }))
      .filter(({ score }) => score !== Infinity)
      .map(({ stream, score }) => {
        const unreadCount = getUnreadCount(stream.id)
        const mentionCount = getMentionCount(stream.id)
        const activityCount = getActivityCount(stream.id)
        const isMuted = mutedStreamIds.has(stream.id)
        const urgency = calculateUrgency(stream, unreadCount, mentionCount, isMuted, activityCount)
        return { stream, score, unreadCount, mentionCount, urgency }
      })

    const sortedStreams = enriched.sort((a, b) => compareStreamEntries(a, b, { isSearching, mode: "recency" }))
    const toStreamItem = ({
      stream,
      unreadCount,
      mentionCount,
      urgency,
    }: (typeof enriched)[number]): QuickSwitcherItem => {
      const asideHost = stream.type === StreamTypes.ASIDE ? stream.parentStreamId : null
      const href = `/w/${workspaceId}/s/${asideHost ?? stream.id}`
      const isArchived = stream.archivedAt != null
      const typeLabel = getStreamTypeLabel(stream.type)
      const isNested = stream.type === StreamTypes.THREAD || stream.type === StreamTypes.DOC
      const notJoined = !isNested && !memberStreamIds.has(stream.id) && isOpenVisibility(stream.visibility)
      const parentLabel = isNested ? parentLabelFor(stream) : null
      let description = parentLabel ? `${typeLabel} in ${parentLabel}` : typeLabel
      if (!isArchived && notJoined) description = `${typeLabel}, not joined`

      let avatarUrl: string | undefined
      if (stream.type === StreamTypes.DM) {
        const peerUserId = dmPeerByStreamId.get(stream.id)
        const peerUser = peerUserId ? usersById.get(peerUserId) : undefined
        avatarUrl = getAvatarUrl(workspaceId, peerUser?.avatarUrl, 64)
      }

      return {
        id: stream.id,
        label: streamLabel(stream),
        description,
        archived: isArchived,
        icon: STREAM_ICONS[stream.type],
        avatarUrl,
        href,
        onSelect: () => {
          closeDialog()
          if (asideHost) {
            openAside({
              hostKey: asideHostKey(href),
              hostStreamId: asideHost,
              asideId: stream.id,
              originScope: draftStreamScope(asideHost),
            })
          }
          if (!pick(asideHost ?? stream.id)) navigate(href)
        },
        urgency,
        unreadCount,
        mentionCount,
      }
    }

    const canShowVirtualDms =
      Boolean(currentUserId) &&
      Boolean(users) &&
      showActive &&
      (typeFilters.length === 0 || typeFilters.includes(StreamTypes.DM))

    if (!canShowVirtualDms) {
      return {
        items: sortedStreams.map(toStreamItem),
        hasRealMatch: sortedStreams.some(({ score }) => !isToleranceMatch(score)),
      }
    }

    const existingDmPeerIds = new Set((dmPeers ?? []).map((peer) => peer.userId))
    const scoredVirtualDms = users!
      .filter(isPickableUser)
      .filter((workspaceUser) => workspaceUser.id !== currentUserId)
      .filter((workspaceUser) => !existingDmPeerIds.has(workspaceUser.id))
      .filter((workspaceUser) => guestDmOpen([workspaceUser.id]))
      .map((workspaceUser) => ({
        workspaceUser,
        score: searchText ? scoreMatch(lowerQuery, [workspaceUser.name]) : 0,
      }))
      .filter(({ score }) => score !== Infinity)

    const hasRealMatch =
      enriched.some(({ score }) => !isToleranceMatch(score)) ||
      scoredVirtualDms.some(({ score }) => !isToleranceMatch(score))

    const keep = (score: number) => !hasRealMatch || !isToleranceMatch(score)

    const virtualDmItems = scoredVirtualDms
      .filter(({ score }) => keep(score))
      .sort((a, b) => a.workspaceUser.name.localeCompare(b.workspaceUser.name))
      .map(
        ({ workspaceUser }): QuickSwitcherItem => ({
          id: createDmDraftId(workspaceUser.id),
          label: workspaceUser.name,
          description: "Start a direct message",
          icon: STREAM_ICONS[StreamTypes.DM],
          avatarUrl: getAvatarUrl(workspaceId, workspaceUser.avatarUrl, 64),
          group: "Users",
          href: `/w/${workspaceId}/s/${createDmDraftId(workspaceUser.id)}`,
          onSelect: () => {
            closeDialog()
            navigate(`/w/${workspaceId}/s/${createDmDraftId(workspaceUser.id)}`)
          },
        })
      )

    return {
      items: [...sortedStreams.filter(({ score }) => keep(score)).map(toStreamItem), ...virtualDmItems],
      hasRealMatch,
    }
  }, [
    activeStreams,
    archivedStreams,
    currentUserId,
    dmPeers,
    users,
    searchText,
    showActive,
    showArchived,
    typeFilters,
    memberStreamIds,
    workspaceId,
    navigate,
    pick,
    closeDialog,
    getUnreadCount,
    getMentionCount,
    getActivityCount,
    mutedStreamIds,
    guestDmOpen,
  ])

  const header = (
    <>
      {(parsedFilters.length > 0 || addingFilter) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-3 py-2">
          {parsedFilters.map((filter, index) => (
            <RemovableValue
              key={index}
              className="gap-1.5 text-xs"
              removeLabel={`Remove filter ${getFilterLabel(filter)}`}
              onRemove={() => handleRemoveFilter(index)}
            >
              <span className="inline-flex text-muted-foreground [&_svg]:h-3.5 [&_svg]:w-3.5">
                {getFilterIcon(filter.type)}
              </span>
              {getFilterLabel(filter)}
            </RemovableValue>
          ))}
          {addingFilter && (
            <FilterSelect
              type={addingFilter}
              users={[]}
              streams={[]}
              streamTypes={STREAM_TYPE_OPTIONS}
              statusOptions={ARCHIVE_STATUS_OPTIONS}
              onSelect={handleFilterSelect}
              onCancel={() => setAddingFilter(null)}
            />
          )}
        </div>
      )}

      <div className="flex items-center gap-2 border-b px-3 py-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs">
              <Plus className="h-3 w-3" />
              Add filter
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {FILTER_TYPES.map(({ type, label, icon }) => (
              <DropdownMenuItem key={type} onClick={() => handleAddFilter(type)}>
                {icon}
                <span className="ml-2">{label}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  )

  return {
    items,
    isLoading: showArchived && isLoadingArchived,
    emptyMessage: "No streams found.",
    header,
    isFilterSelectActive: addingFilter !== null,
    closeFilterSelect,
    searchText,
    hasFilters: parsedFilters.length > 0,
    hasRealMatch,
  }
}
