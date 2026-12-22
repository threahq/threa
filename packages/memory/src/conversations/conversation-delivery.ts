import type { Querier } from "@threahq/backend-common"
import type { Visibility } from "@threahq/types"
import { RecordMessageRepository, RecordStreamRepository, type RecordStream, threadOpeningId } from "@threahq/record"

export async function resolveConversationDelivery(
  client: Querier,
  stream: Pick<RecordStream, "type" | "parentAnchorId" | "workspaceId" | "visibility"> | null
): Promise<{ parentStreamId: string | undefined; streamVisibility: Visibility | undefined }> {
  const openingId = stream ? threadOpeningId(stream) : null
  if (stream && openingId) {
    const parentMessage = await RecordMessageRepository.findById(client, stream.workspaceId, openingId)
    const parentStreamId = parentMessage?.streamId
    const parentStream = parentMessage
      ? await RecordStreamRepository.findById(client, stream.workspaceId, parentMessage.streamId)
      : null
    return { parentStreamId, streamVisibility: parentStream?.visibility }
  }
  return { parentStreamId: undefined, streamVisibility: stream?.visibility }
}
