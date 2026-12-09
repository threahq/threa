import type { ContextCategory, StreamContextRefKind } from "@threahq/types"

export { MESSAGE_BODY_CONTEXT_CATEGORIES } from "@threahq/types"
export type { ContextCategory, StreamContextRefKind } from "@threahq/types"

export interface NewStreamContextItem {
  id: string
  workspaceId: string
  streamId: string
  rootStreamId: string
  category: ContextCategory
  refKind: StreamContextRefKind
  refId: string
  groupKey: string
  sourceMessageId: string | null
  authorId: string | null
  occurredAt: Date
  sequence: bigint | null
  snippet: string
  detail: Record<string, unknown>
}
