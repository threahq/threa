import { useCallback } from "react"
import { useParams } from "react-router-dom"
import { indexStreams, useWorkspaceStreamsSelect, type CachedStream } from "@/stores/workspace-store"

export function useCanOpenStream(workspaceId: string | undefined, streamId: string): boolean {
  const { streamId: currentStreamId } = useParams<{ streamId: string }>()
  const selectKnown = useCallback((rows: CachedStream[]) => indexStreams(rows).has(streamId), [streamId])
  const known = useWorkspaceStreamsSelect(workspaceId, selectKnown)
  return streamId === currentStreamId || known
}
