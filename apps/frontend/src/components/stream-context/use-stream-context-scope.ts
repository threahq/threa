import { StreamTypes, type StreamContextScope } from "@threahq/types"
import { useStreamFromStore } from "@/stores/stream-store"

export function useStreamContextScope(
  workspaceId: string,
  streamId: string
): { rootStreamId: string; scope: StreamContextScope } {
  const stream = useStreamFromStore(workspaceId, streamId)
  return {
    rootStreamId: stream?.rootStreamId ?? streamId,
    scope: stream?.type === StreamTypes.THREAD ? "stream" : "tree",
  }
}
