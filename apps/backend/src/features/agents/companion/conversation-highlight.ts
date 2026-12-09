import type { Querier } from "../../../db"
import { ConversationStatuses } from "@threahq/types"
import { ConversationRepository, type Conversation } from "@threahq/memory"

function eligibleTopic(conversation: Conversation): string | null {
  if (conversation.status === ConversationStatuses.RESOLVED) return null
  const topic = conversation.topicSummary?.trim()
  return topic ? topic : null
}

export interface ResolveEligibleConversationParams {
  workspaceId: string
  preferMessageId: string
  windowMessageIds: string[]
  isEligible: (conversation: Conversation) => boolean
}

export async function resolveEligibleConversation(
  db: Querier,
  params: ResolveEligibleConversationParams
): Promise<Conversation | null> {
  const { workspaceId, preferMessageId, windowMessageIds, isEligible } = params

  const preferred = await ConversationRepository.findPrimaryByMessageId(db, workspaceId, preferMessageId)
  if (preferred && isEligible(preferred)) return preferred

  if (windowMessageIds.length === 0) return null
  const overlapping = await ConversationRepository.findByMessageIds(db, workspaceId, windowMessageIds)
  for (const conversation of overlapping) {
    if (isEligible(conversation)) return conversation
  }
  return null
}

export async function loadConversationHighlight(
  db: Querier,
  params: { workspaceId: string; triggerMessageId: string; windowMessageIds: string[] }
): Promise<string | null> {
  const conversation = await resolveEligibleConversation(db, {
    workspaceId: params.workspaceId,
    preferMessageId: params.triggerMessageId,
    windowMessageIds: params.windowMessageIds,
    isEligible: (c) => eligibleTopic(c) !== null,
  })
  return conversation ? eligibleTopic(conversation) : null
}
