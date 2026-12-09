import { useCallback } from "react"
import { findArchivedAncestor, type ArchivalChainStream } from "@/lib/streams"
import { indexStreams, useWorkspaceStreamsSelect, type CachedStream } from "@/stores/workspace-store"

export interface EffectiveArchivedInput {
  workspaceId: string
  stream: ArchivalChainStream | null | undefined
  fallbackArchived: { streamId: string; archivedAt: string } | boolean | null | undefined
}

export interface EffectiveArchived {
  ownArchived: boolean
  ancestorArchived: boolean
  sealedById: string | null
  isArchived: boolean
}

export function useEffectiveArchived({
  workspaceId,
  stream,
  fallbackArchived,
}: EffectiveArchivedInput): EffectiveArchived {
  const streamId = stream?.id
  const parentStreamId = stream?.parentStreamId
  const rootStreamId = stream?.rootStreamId
  const selectAncestor = useCallback(
    (streams: CachedStream[]) => {
      if (!streamId) return null
      const index = indexStreams(streams)
      const found = findArchivedAncestor({ id: streamId, parentStreamId, rootStreamId }, (id) => index.get(id))
      return { resolved: found.resolved, sealedById: found.sealedBy?.id ?? null }
    },
    [streamId, parentStreamId, rootStreamId]
  )
  const ancestor = useWorkspaceStreamsSelect(workspaceId, selectAncestor)
  let ancestorArchived: boolean
  let sealedById: string | null
  if (ancestor?.resolved) {
    ancestorArchived = ancestor.sealedById !== null
    sealedById = ancestor.sealedById
  } else {
    ancestorArchived = fallbackArchived != null && fallbackArchived !== false
    sealedById = typeof fallbackArchived === "object" && fallbackArchived !== null ? fallbackArchived.streamId : null
  }
  const ownArchived = stream?.archivedAt != null
  return { ownArchived, ancestorArchived, sealedById, isArchived: ownArchived || ancestorArchived }
}
