import { StreamTypes } from "@threahq/types"
import type { Querier } from "@threahq/backend-common"
import type { RecordStream } from "@threahq/record"
import type { ContextEnrichment } from "../host"

/**
 * The conversation a card-anchored thread branches FROM.
 *
 * Board nesting is derived from the stream graph, and that derivation only
 * reaches threads anchored on a member MESSAGE — a thread hanging off a card
 * event has no message to look up, so its conversation renders as a standalone
 * top-level card. A subagent's thread is exactly that shape, so its parent is
 * written down instead: `conversations.parent_conversation_id`, which the board
 * reads as a second source.
 */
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
