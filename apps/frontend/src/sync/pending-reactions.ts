import type { Table } from "dexie"
import type { CachedEvent, PendingOperation, ThreaDatabase } from "@/db"
import { readingOnly } from "@/db/transaction-middleware"

type Reactions = Record<string, string[]>

const REACTION_OPERATION_TYPES = ["add_reaction", "remove_reaction"] as const

export function isReactionOperation(op: PendingOperation): boolean {
  return (REACTION_OPERATION_TYPES as readonly string[]).includes(op.type)
}

type ShownReaction = PendingOperation & {
  payload: { messageId: string; streamId: string; key: string; userId: string }
}

/**
 * Whether a queued reaction change was shown on screen. Ops without a reactor
 * were not: queued by older builds, or an add whose key the server would store differently.
 */
export function isShownReaction(op: PendingOperation): op is ShownReaction {
  return (
    isReactionOperation(op) &&
    typeof op.payload.streamId === "string" &&
    typeof op.payload.key === "string" &&
    typeof op.payload.userId === "string"
  )
}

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
export type PendingReactions = (messageId: string, reactions: Reactions | undefined) => Reactions | undefined

/**
 * Reads the shown reaction changes still queued in a workspace, keyed by
 * message wherever it lives now. Callers read and write in one transaction
 * that includes `pendingOperations`.
 */
export async function readPendingReactions(database: ThreaDatabase, workspaceId: string): Promise<PendingReactions> {
  const queued = await database.pendingOperations
    .where("type")
    .anyOf(REACTION_OPERATION_TYPES)
    .filter((op) => op.workspaceId === workspaceId)
    .toArray()
  const shown = queued.filter(isShownReaction).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
  const byMessage = new Map<string, ShownReaction[]>()
  for (const op of shown) {
    byMessage.set(op.payload.messageId, [...(byMessage.get(op.payload.messageId) ?? []), op])
  }
  return (messageId, reactions) => {
    const ops = byMessage.get(messageId)
    if (!ops) return reactions
    const start = reactions ?? {}
    const next = ops.reduce(
      (current, op) =>
        withReactor(
          current,
          { emoji: op.payload.key, userId: op.payload.userId },
          op.type === "add_reaction" ? "added" : "removed"
        ),
      start
    )
    return next === start ? reactions : next
  }
}

/**
 * Runs `write` in one readwrite transaction over `tables` and the queue, with
 * the workspace's queued reaction changes, so a change is laid over exactly
 * until its op leaves the queue. The queue is only read, so the write keeps
 * the durability of its own stores.
 */
export function transactionWithPendingReactions<T>(
  database: ThreaDatabase,
  workspaceId: string,
  tables: Table[],
  write: (pending: PendingReactions) => Promise<T>
): Promise<T> {
  return readingOnly([database.pendingOperations.name], () =>
    database.transaction("rw", [...tables, database.pendingOperations], async () =>
      write(await readPendingReactions(database, workspaceId))
    )
  )
}

export function withPendingReactions(row: CachedEvent, pending: PendingReactions): CachedEvent {
  if (row.eventType !== "message_created") return row
  const payload = row.payload as { messageId?: string; reactions?: Reactions }
  if (typeof payload.messageId !== "string") return row
  const reactions = pending(payload.messageId, payload.reactions)
  return reactions === payload.reactions ? row : { ...row, payload: { ...payload, reactions } }
}
