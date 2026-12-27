import { accountDbName, getActiveDb } from "@/db/database"
import type { PushedMessage } from "./sw-messages"

export async function isPushedMessageRead(message: PushedMessage): Promise<boolean> {
  const { workspaceId, streamId, messageId, workosUserId } = message
  const db = getActiveDb()
  if (db.name !== accountDbName(workosUserId)) return false

  const unread = await db.unreadState.get(workspaceId)
  if (unread?.readMessageIds?.[streamId]?.includes(messageId)) return true

  const readState = await db.streamReadState.get(`${workspaceId}:${streamId}`)
  if (readState?.lastReadSequence == null) return false
  const events = await db.events.where("[workspaceId+payload.messageId]").equals([workspaceId, messageId]).toArray()
  const created = events.find((event) => event.streamId === streamId && event.eventType === "message_created")
  return created !== undefined && BigInt(created.sequence) <= BigInt(readState.lastReadSequence)
}
