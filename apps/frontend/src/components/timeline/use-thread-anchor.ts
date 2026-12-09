import { createDraftPanelId } from "@/contexts"
import { useAgentActivityForAnchor } from "@/stores/agent-activity-store"

export interface ThreadAnchorWiring {
  effectiveThreadId: string | undefined
  draftPanelId: string
  replyPanelId: string
}

export function useThreadAnchor(
  workspaceId: string,
  streamId: string,
  anchorId: string,
  opts: { threadId?: string | null }
): ThreadAnchorWiring {
  const sessions = useAgentActivityForAnchor(workspaceId, anchorId)
  const inFlightThreadId = sessions.find((s) => s.streamId !== streamId)?.streamId
  const effectiveThreadId = opts.threadId ?? inFlightThreadId ?? undefined
  const draftPanelId = createDraftPanelId(streamId, anchorId)
  return { effectiveThreadId, draftPanelId, replyPanelId: effectiveThreadId ?? draftPanelId }
}
