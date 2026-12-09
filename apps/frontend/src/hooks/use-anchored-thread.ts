import { useMemo } from "react"
import { StreamTypes } from "@threahq/types"
import { useWorkspaceStreamsRaw } from "@/stores/workspace-store"

export function useAnchoredThreadId(
  workspaceId: string | undefined,
  parentStreamId: string | null | undefined,
  anchorId: string | null | undefined
): string | null {
  const streams = useWorkspaceStreamsRaw(workspaceId)
  return useMemo(() => {
    if (!parentStreamId || !anchorId) return null
    const thread = streams.find(
      (stream) =>
        stream.type === StreamTypes.THREAD &&
        stream.parentStreamId === parentStreamId &&
        (stream.parentAnchorId ?? stream.parentMessageId) === anchorId
    )
    return thread?.id ?? null
  }, [streams, parentStreamId, anchorId])
}
