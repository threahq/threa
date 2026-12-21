import { useMemo } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { Tag } from "@/components/icons"
import {
  useWorkspaceDmPeers,
  useWorkspaceLabels,
  useWorkspaceStreams,
  useWorkspaceUsers,
} from "@/stores/workspace-store"
import { resolveStreamName } from "@/lib/streams"
import { streamTypeIcon } from "@/lib/stream-visuals"
import { FilterChip } from "@/components/board/board-filter-pickers"
import { BOARD_STREAM_TYPE_LABELS } from "@/lib/board/stream-type-labels"
import type { BoardViewSelection } from "@/lib/board/filter-state"
import {
  BOARD_SCOPE_PARAM,
  BOARD_EXCLUDE_SCOPE_PARAM,
  BOARD_TYPE_PARAM,
  BOARD_EXCLUDE_TYPE_PARAM,
  BOARD_LABEL_PARAM,
  BOARD_EXCLUDE_LABEL_PARAM,
  removeAxisValueSearch,
} from "@/components/board/board-filter-params"

export function BoardActiveFilterChips({
  workspaceId,
  selection,
}: {
  workspaceId: string
  selection: BoardViewSelection
}) {
  const location = useLocation()
  const navigate = useNavigate()

  const streams = useWorkspaceStreams(workspaceId)
  const users = useWorkspaceUsers(workspaceId)
  const dmPeers = useWorkspaceDmPeers(workspaceId)
  const labels = useWorkspaceLabels(workspaceId)
  const labelById = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels])
  const streamById = useMemo(() => new Map(streams.map((s) => [s.id, s])), [streams])

  const remove = (param: string, value: string) =>
    navigate(`${location.pathname}${removeAxisValueSearch(location.search, param, value)}`)

  const streamName = (id: string) => resolveStreamName(id, { streams, users, dmPeers }, "sidebar") ?? "Unknown stream"
  const labelName = (id: string) => labelById.get(id)?.name ?? "Unknown label"
  const streamIcon = (id: string) => streamTypeIcon(streamById.get(id)?.type ?? "channel")

  return (
    <>
      {selection.scopeStreamIds.map((id) => (
        <FilterChip
          key={`in-${id}`}
          icon={streamIcon(id)}
          label={streamName(id)}
          onRemove={() => remove(BOARD_SCOPE_PARAM, id)}
          removeLabel={`Remove ${streamName(id)} from the board scope`}
        />
      ))}
      {selection.excludeStreamIds.map((id) => (
        <FilterChip
          key={`not-in-${id}`}
          icon={streamIcon(id)}
          label={streamName(id)}
          excluded
          onRemove={() => remove(BOARD_EXCLUDE_SCOPE_PARAM, id)}
          removeLabel={`Stop excluding ${streamName(id)} from the board`}
        />
      ))}
      {selection.scopeStreamTypes.map((type) => (
        <FilterChip
          key={`is-${type}`}
          icon={streamTypeIcon(type)}
          label={BOARD_STREAM_TYPE_LABELS[type]}
          onRemove={() => remove(BOARD_TYPE_PARAM, type)}
          removeLabel={`Remove ${BOARD_STREAM_TYPE_LABELS[type]} from the board scope`}
        />
      ))}
      {selection.excludeStreamTypes.map((type) => (
        <FilterChip
          key={`not-is-${type}`}
          icon={streamTypeIcon(type)}
          label={BOARD_STREAM_TYPE_LABELS[type]}
          excluded
          onRemove={() => remove(BOARD_EXCLUDE_TYPE_PARAM, type)}
          removeLabel={`Stop excluding ${BOARD_STREAM_TYPE_LABELS[type]} from the board`}
        />
      ))}
      {selection.scopeLabelIds.map((id) => (
        <FilterChip
          key={`label-${id}`}
          icon={Tag}
          label={labelName(id)}
          swatch={labelById.get(id)?.color}
          onRemove={() => remove(BOARD_LABEL_PARAM, id)}
          removeLabel={`Remove the ${labelName(id)} label from the board scope`}
        />
      ))}
      {selection.excludeLabelIds.map((id) => (
        <FilterChip
          key={`not-label-${id}`}
          icon={Tag}
          label={labelName(id)}
          swatch={labelById.get(id)?.color}
          excluded
          onRemove={() => remove(BOARD_EXCLUDE_LABEL_PARAM, id)}
          removeLabel={`Stop excluding the ${labelName(id)} label from the board`}
        />
      ))}
    </>
  )
}
