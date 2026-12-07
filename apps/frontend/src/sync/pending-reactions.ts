import type { CachedEvent, PendingOperation, ThreaDatabase } from "@/db"

type Reactions = Record<string, string[]>

export function withReactor(
  reactions: Reactions,
  { emoji, userId }: { emoji: string; userId: string },
  change: "added" | "removed"
): Reactions {
  const existing = reactions[emoji] ?? []
  if (existing.includes(userId) === (change === "added")) return reactions
  const next = { ...reactions }
  const others = existing.filter((id) => id !== userId)
  if (change === "added") next[emoji] = [...existing, userId]
  else if (others.length > 0) next[emoji] = others
  else delete next[emoji]
  return next
}

/** Server reactions for a message, with the user's unconfirmed changes to them laid over in the order they were made. */
type PendingReactions = (streamId: string, messageId: string, reactions: Reactions | undefined) => Reactions | undefined

/**
 * Reads the queued reaction changes of a workspace. Callers read and write in
 * one transaction that includes `pendingOperations`, so a change is laid over
 * exactly until its op leaves the queue. Ops without a reactor were never shown
 * (queued by older builds, or an add whose key the server would store differently).
 */
export async function readPendingReactions(database: ThreaDatabase, workspaceId: string): Promise<PendingReactions> {
  const queued = await database.pendingOperations
    .orderBy("createdAt")
    .filter(
      (op) =>
        op.workspaceId === workspaceId &&
        (op.type === "add_reaction" || op.type === "remove_reaction") &&
        typeof op.payload.streamId === "string" &&
        typeof op.payload.key === "string" &&
        typeof op.payload.userId === "string"
    )
    .toArray()
  const byMessage = new Map<string, PendingOperation[]>()
  for (const op of queued) {
    const id = `${op.payload.streamId}:${op.payload.messageId}`
    byMessage.set(id, [...(byMessage.get(id) ?? []), op])
  }
  return (streamId, messageId, reactions) => {
    const ops = byMessage.get(`${streamId}:${messageId}`)
    if (!ops) return reactions
    const start = reactions ?? {}
    const next = ops.reduce(
      (current, op) =>
        withReactor(
          current,
          { emoji: op.payload.key as string, userId: op.payload.userId as string },
          op.type === "add_reaction" ? "added" : "removed"
        ),
      start
    )
    return next === start ? reactions : next
  }
}

export function withPendingReactions(row: CachedEvent, pending: PendingReactions): CachedEvent {
  if (row.eventType !== "message_created") return row
  const payload = row.payload as { messageId?: string; reactions?: Reactions }
  if (typeof payload.messageId !== "string") return row
  const reactions = pending(row.streamId, payload.messageId, payload.reactions)
  return reactions === payload.reactions ? row : { ...row, payload: { ...payload, reactions } }
}
