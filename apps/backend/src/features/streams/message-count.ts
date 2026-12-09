import type { Querier } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { StreamRepository, type MessageCountChange } from "./repository"

export async function lockMessageCountStreams(
  client: Querier,
  workspaceId: string,
  streamIds: readonly string[]
): Promise<void> {
  const chainIds = await StreamRepository.listAncestorChainIds(client, workspaceId, streamIds)
  await StreamRepository.findByIdsForUpdateBlocking(client, workspaceId, chainIds)
}

export async function adjustStreamMessageCount(
  client: Querier,
  workspaceId: string,
  streamId: string,
  delta: number
): Promise<void> {
  await lockMessageCountStreams(client, workspaceId, [streamId])
  const change = await StreamRepository.adjustMessageCount(client, workspaceId, streamId, delta)
  if (change) await publishStreamMessageCount(client, change)
}

export async function publishStreamMessageCount(client: Querier, change: MessageCountChange): Promise<void> {
  await OutboxRepository.insert(client, "stream:message_count", {
    workspaceId: change.workspaceId,
    streamId: change.streamId,
    rootStreamId: change.rootStreamId,
    streamVisibility: change.accessVisibility,
    messageCount: change.messageCount,
    messageCountRevision: change.messageCountRevision,
  })
}
