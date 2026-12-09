import { useCallback, useMemo } from "react"
import { useParams } from "react-router-dom"
import { StreamTypes } from "@threahq/types"
import type { ChannelItem } from "./types"
import { ChannelList } from "./channel-list"
import { useWorkspaceStreams } from "@/stores/workspace-store"
import { rankMatches } from "@/lib/match-score"
import { getStreamName, isLinkableStreamType, isUtilityStream, streamChipSlug, streamLabel } from "@/lib/streams"
import { useSuggestion } from "./use-suggestion"

function channelsFirst(type: string): number {
  return type === StreamTypes.CHANNEL ? 0 : 1
}

export function parseChannelQuery(query: string): { channelsOnly: boolean; term: string } {
  return query.startsWith("#") ? { channelsOnly: true, term: query.slice(1) } : { channelsOnly: false, term: query }
}

export function filterChannels(items: ChannelItem[], query: string): ChannelItem[] {
  const { channelsOnly, term } = parseChannelQuery(query)
  const scope = channelsOnly ? items.filter((item) => item.type === "channel") : items
  return rankMatches(scope, term, (item) => ({ labels: item.name ? [item.slug, item.name] : [item.slug] }))
}

export function useChannelSuggestion() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const streams = useWorkspaceStreams(workspaceId ?? "")

  const channels = useMemo<ChannelItem[]>(() => {
    return streams
      .filter(
        (stream) =>
          isLinkableStreamType(stream.type) &&
          !stream.archivedAt &&
          !isUtilityStream(stream) &&
          getStreamName(stream) !== null
      )
      .sort((a, b) => channelsFirst(a.type) - channelsFirst(b.type))
      .map((stream) => {
        const label = streamLabel(stream, "generic")
        return {
          id: stream.id,
          slug: streamChipSlug(stream),
          name: label.startsWith("#") ? label.slice(1) : label,
          type: stream.type === StreamTypes.SCRATCHPAD ? ("scratchpad" as const) : ("channel" as const),
        }
      })
  }, [streams])

  const renderList = useCallback(
    (props: {
      ref: React.RefObject<{ onKeyDown: (event: KeyboardEvent) => boolean } | null>
      items: ChannelItem[]
      clientRect: (() => DOMRect | null) | null
      command: (item: ChannelItem) => void
      query: string
    }) => {
      const { channelsOnly, term } = parseChannelQuery(props.query)
      return (
        <ChannelList
          ref={props.ref}
          items={props.items}
          clientRect={props.clientRect}
          command={props.command}
          deferSelection={(channelsOnly && !term.trim()) || term.endsWith(" ")}
        />
      )
    },
    []
  )

  const { suggestionConfig, renderSuggestionList, isActive, close } = useSuggestion<ChannelItem>({
    extensionName: "channelLink",
    getItems: () => channels,
    filterItems: filterChannels,
    renderList,
  })

  return {
    suggestionConfig,
    renderChannelList: renderSuggestionList,
    isActive,
    close,
  }
}
