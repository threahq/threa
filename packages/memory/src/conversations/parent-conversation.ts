import { StreamTypes } from "@threahq/types"
import type { Querier } from "@threahq/backend-common"
import type { RecordStream } from "@threahq/record"
import type { ContextEnrichment } from "../host"

export async function resolveEventAnchoredParentConversationId(
  db: Querier,
  context: Pick<ContextEnrichment, "cardAnchorParentConversationId">,
  stream: Pick<RecordStream, "type" | "parentAnchorId" | "workspaceId"> | null | undefined
): Promise<string | undefined> {
  if (!stream || stream.type !== StreamTypes.THREAD) return undefined
  const anchorId = stream.parentAnchorId
  if (!anchorId?.startsWith("event_")) return undefined

  return context.cardAnchorParentConversationId(db, stream.workspaceId, anchorId)
}
