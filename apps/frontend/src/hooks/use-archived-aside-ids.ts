import { useMemo } from "react"
import { StreamTypes } from "@threahq/types"
import { useWorkspaceStreams } from "@/stores/workspace-store"

export function useArchivedAsideIds(workspaceId: string): ReadonlySet<string> {
  const streams = useWorkspaceStreams(workspaceId)
  return useMemo(
    () => new Set(streams.filter((stream) => stream.type === StreamTypes.ASIDE && stream.archivedAt).map((s) => s.id)),
    [streams]
  )
}
