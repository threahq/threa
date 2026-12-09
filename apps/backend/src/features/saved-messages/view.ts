import type { SavedMessageView, SavedMessageSnapshot } from "@threahq/types"
import { type Querier } from "../../db"
import { StreamRepository, listAccessibleStreamIds, type Stream } from "../streams"
import { MessageRepository, type Message } from "../messaging"
import type { SavedMessage } from "./repository"

export async function resolveSavedView(
  db: Querier,
  workspaceId: string,
  userId: string,
  rows: SavedMessage[]
): Promise<SavedMessageView[]> {
  if (rows.length === 0) return []

  const messageIds = Array.from(new Set(rows.flatMap((r) => (r.messageId ? [r.messageId] : []))))
  const streamIds = Array.from(new Set(rows.flatMap((r) => (r.streamId ? [r.streamId] : []))))

  const [messages, streams, accessibleStreamIds] = await Promise.all([
    MessageRepository.findByIds(db, workspaceId, messageIds),
    StreamRepository.findByIds(db, workspaceId, streamIds),
    listAccessibleStreamIds(db, workspaceId, userId, streamIds),
  ])
  const streamById = new Map(streams.map((s) => [s.id, s]))

  return rows.map((row) =>
    toView(
      row,
      row.messageId ? (messages.get(row.messageId) ?? null) : null,
      row.streamId ? (streamById.get(row.streamId) ?? null) : null,
      row.streamId !== null && accessibleStreamIds.has(row.streamId)
    )
  )
}

function toView(
  row: SavedMessage,
  message: Message | null,
  stream: Stream | null,
  hasAccess: boolean
): SavedMessageView {
  let snapshot: SavedMessageSnapshot | null = null
  let unavailableReason: SavedMessageView["unavailableReason"] = null

  if (row.messageId === null) {
  } else if (!message || message.deletedAt !== null) {
    unavailableReason = "deleted"
  } else if (!hasAccess) {
    unavailableReason = "access_lost"
  } else {
    snapshot = {
      authorId: message.authorId,
      authorType: message.authorType,
      contentJson: message.contentJson,
      contentMarkdown: message.contentMarkdown,
      createdAt: message.createdAt.toISOString(),
      editedAt: message.editedAt?.toISOString() ?? null,
      streamName: stream?.displayName ?? null,
    }
  }

  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    messageId: row.messageId,
    streamId: row.streamId,
    conversationId: row.conversationId,
    status: row.status,
    title: row.title,
    note: row.note,
    remindAt: row.remindAt?.toISOString() ?? null,
    reminderSentAt: row.reminderSentAt?.toISOString() ?? null,
    savedAt: row.savedAt.toISOString(),
    statusChangedAt: row.statusChangedAt.toISOString(),
    message: snapshot,
    unavailableReason,
  }
}
