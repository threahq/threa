import type { Querier } from "@threahq/backend-common"
import { StreamTypes, type Visibility } from "@threahq/types"
import { RecordMessageRepository, RecordStreamRepository, type RecordStream } from "@threahq/record"

/**
 * Resolve the routing dimensions a `conversation:created`/`updated` event needs:
 * the parent channel's stream id (for thread discoverability) and the
 * **access-root** stream's visibility (INV-62) — the parent channel for a thread,
 * the stream itself otherwise. Visibility gates workspace-wide board delivery in
 * `delivery-groups.ts`: a public root reaches the whole workspace, anything else
 * stays scoped to the stream's members.
 *
 * The single home for the thread→root rule, shared by the synchronous assigner,
 * the async boundary extractor, and the reassign path so the three can't drift.
 */
export async function resolveConversationDelivery(
  client: Querier,
  stream: Pick<RecordStream, "type" | "parentAnchorId" | "workspaceId" | "visibility"> | null
): Promise<{ parentStreamId: string | undefined; streamVisibility: Visibility | undefined }> {
  if (stream?.type === StreamTypes.THREAD && stream.parentAnchorId?.startsWith("msg_")) {
    const parentMessage = await RecordMessageRepository.findById(client, stream.workspaceId, stream.parentAnchorId)
    const parentStreamId = parentMessage?.streamId
    const parentStream = parentMessage
      ? await RecordStreamRepository.findById(client, stream.workspaceId, parentMessage.streamId)
      : null
    return { parentStreamId, streamVisibility: parentStream?.visibility }
  }
  return { parentStreamId: undefined, streamVisibility: stream?.visibility }
}
