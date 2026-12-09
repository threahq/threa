import type { Querier } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { StreamRepository } from "./repository"

export interface ThreadUpdatedSource {
  id: string
  workspaceId: string
  parentStreamId: string | null
  parentAnchorId?: string | null
  replyCount?: number
}

export async function publishThreadUpdated(
  client: Querier,
  thread: ThreadUpdatedSource,
  options: { includeReplyCount?: boolean } = {}
): Promise<void> {
  if (!thread.parentStreamId || !thread.parentAnchorId) return
  const includeReplyCount = options.includeReplyCount ?? true
  const threadSummary = await StreamRepository.findThreadSummaryByParentMessage(
    client,
    thread.workspaceId,
    thread.parentStreamId,
    thread.parentAnchorId
  )
  await OutboxRepository.insert(client, "thread:updated", {
    workspaceId: thread.workspaceId,
    streamId: thread.parentStreamId,
    parentStreamId: thread.parentStreamId,
    anchorId: thread.parentAnchorId,
    threadId: thread.id,
    ...(includeReplyCount ? { replyCount: thread.replyCount ?? 0 } : {}),
    threadSummary,
  })
}
