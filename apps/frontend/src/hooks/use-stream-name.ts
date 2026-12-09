import { resolveStreamName, type FallbackContext } from "@/lib/streams"
import { useWorkspaceStreams, useWorkspaceUsers, useWorkspaceDmPeers } from "@/stores/workspace-store"

export function useStreamName(workspaceId: string, streamId: string, context?: FallbackContext): string | null {
  const streams = useWorkspaceStreams(workspaceId)
  const users = useWorkspaceUsers(workspaceId)
  const dmPeers = useWorkspaceDmPeers(workspaceId)
  return resolveStreamName(streamId, { streams, users, dmPeers }, context)
}
