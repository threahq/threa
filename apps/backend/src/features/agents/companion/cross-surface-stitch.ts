import type { Querier } from "../../../db"
import { ConversationStatuses, StreamTypes } from "@threahq/types"
import type { Stream } from "../../streams"
import { MessageRepository, type Message } from "../../messaging"
import type { Conversation } from "@threahq/memory"
import { formatTime, type TemporalContext } from "@threahq/backend-common"
import { trimToCharBudget } from "../context-builder"
import { resolveEligibleConversation } from "./conversation-highlight"

export interface CrossSurfaceStitch {
  messages: Message[]
  topic: string | null
}

const FALLBACK_WINDOW_MESSAGES = 20

function hasMembers(conversation: Conversation): boolean {
  return conversation.status !== ConversationStatuses.RESOLVED && conversation.messageIds.length > 0
}

export async function loadCrossSurfaceStitch(
  db: Querier,
  params: { workspaceId: string; thread: Stream; maxChars: number }
): Promise<CrossSurfaceStitch | null> {
  const { workspaceId, thread, maxChars } = params

  if (thread.type !== StreamTypes.THREAD || !thread.parentAnchorId?.startsWith("msg_") || maxChars <= 0) return null

  const spawningMessage = await MessageRepository.findThreadRoot(db, workspaceId, thread)
  if (!spawningMessage) return null

  const recent = await MessageRepository.list(db, workspaceId, spawningMessage.streamId, {
    limit: FALLBACK_WINDOW_MESSAGES,
  })
  const conversation = await resolveEligibleConversation(db, {
    workspaceId,
    preferMessageId: spawningMessage.id,
    windowMessageIds: recent.map((m) => m.id),
    isEligible: hasMembers,
  })
  if (!conversation) return null

  const memberIds = conversation.messageIds.filter((id) => id !== spawningMessage.id)
  if (memberIds.length === 0) return null

  const byId = await MessageRepository.findByIds(db, workspaceId, memberIds)
  const members = memberIds
    .map((id) => byId.get(id))
    .filter((m): m is Message => m !== undefined && !m.deletedAt)
    .sort((a, b) => {
      if (a.sequence < b.sequence) return -1
      if (a.sequence > b.sequence) return 1
      return 0
    })
  if (members.length === 0) return null

  const kept = trimToCharBudget(members, maxChars)
  if (kept.length === 1 && kept[0].contentMarkdown.length > maxChars) return null
  return { messages: kept, topic: conversation.topicSummary?.trim() || null }
}

export function formatSpawnedFromContext(
  stitch: CrossSurfaceStitch,
  authorNames: Map<string, string>,
  temporal: TemporalContext | undefined
): string {
  const lines: string[] = []
  if (stitch.topic) {
    lines.push(`Topic: ${stitch.topic}`, "")
  }
  for (const message of stitch.messages) {
    const author = authorNames.get(message.authorId) ?? "Unknown"
    const time = temporal ? ` (${formatTime(message.createdAt, temporal.timezone, temporal.timeFormat)})` : ""
    lines.push(`${author}${time}: ${message.contentMarkdown}`)
  }
  return lines.join("\n")
}
