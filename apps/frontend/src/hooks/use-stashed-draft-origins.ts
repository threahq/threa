import { useMemo } from "react"
import { conversationOriginLabel, subtopicOriginLabel, threadOriginLabel } from "@/lib/drafts/origin-label"
import { resolveStreamName, streamFallbackLabel } from "@/lib/streams"
import { shareMap, useShared } from "@/lib/structural-sharing"
import { useWorkspaceDmPeers, useWorkspaceStreams, useWorkspaceUsers } from "@/stores/workspace-store"
import type { StashedDraftOrigin } from "./use-stashed-drafts"

export interface StashedDraftRowOrigin {
  tier: "own" | "borrowed"
  label: string
  checkedOutElsewhere: boolean
  openHref: string | null
  openConversationId: string | null
  openCarriesDraft: boolean
}

export function useStashedDraftOrigins(
  workspaceId: string,
  originByDraftId: Map<string, StashedDraftOrigin>
): Map<string, StashedDraftRowOrigin> {
  const streams = useWorkspaceStreams(workspaceId)
  const users = useWorkspaceUsers(workspaceId)
  const dmPeers = useWorkspaceDmPeers(workspaceId)

  const origins = useMemo(() => {
    const caches = { streams, users, dmPeers }
    const streamName = (streamId: string) => resolveStreamName(streamId, caches, "sidebar")
    const label = (origin: StashedDraftOrigin): string => {
      switch (origin.kind) {
        case "stream":
          return streamName(origin.streamId) ?? streamFallbackLabel("channel", "sidebar")
        case "thread":
          return threadOriginLabel(origin.streamId ? streamName(origin.streamId) : null)
        case "conversation":
        case "branch":
          return conversationOriginLabel(
            origin.title ?? (origin.anchorStreamId ? streamName(origin.anchorStreamId) : null)
          )
        case "subtopic":
          return subtopicOriginLabel(origin.title ?? streamName(origin.streamId))
      }
    }
    const map = new Map<string, StashedDraftRowOrigin>()
    for (const [draftId, origin] of originByDraftId) {
      map.set(draftId, {
        tier: origin.tier,
        label: label(origin),
        checkedOutElsewhere: origin.checkedOutElsewhere,
        openHref: origin.openHref,
        openConversationId: origin.openConversationId,
        openCarriesDraft: origin.openCarriesDraft,
      })
    }
    return map
  }, [originByDraftId, streams, users, dmPeers])
  return useShared(origins, shareMap)
}
