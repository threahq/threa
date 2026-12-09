import { useMemo } from "react"
import type { StreamContextBagPayload } from "@threahq/types"
import { useWorkspaceStreams } from "@/stores/workspace-store"

const EMPTY: StreamContextBagPayload = { bag: null, refs: [] }

export function useCachedStreamContextBag(
  workspaceId: string | undefined,
  streamId: string | undefined
): StreamContextBagPayload {
  const streams = useWorkspaceStreams(workspaceId)
  return useMemo(() => {
    if (!streamId) return EMPTY
    const stream = streams.find((s) => s.id === streamId)
    return stream?.contextBag ?? EMPTY
  }, [streams, streamId])
}
