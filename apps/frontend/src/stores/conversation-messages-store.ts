import { useEffect, useMemo, useState } from "react"
import { useLiveQuery } from "dexie-react-hooks"
import { db, type CachedConversationMessage } from "@/db"
import type { BoardPostMessage } from "@threahq/types"
import { workspaceScopedKey } from "@/lib/workspace-scoped-key"
import { readPendingReactions } from "@/sync/pending-reactions"

const EMPTY: CachedConversationMessage[] = []

function toCached(workspaceId: string, conversationId: string, message: BoardPostMessage): CachedConversationMessage {
  return {
    ...message,
    messageId: message.id,
    conversationId,
    workspaceId,
    _cachedAt: Date.now(),
  }
}

/**
 * Land a conversation's server backfill (`GET /conversations/:id/board-messages`)
 * in IDB so the expanded card and the panel render it from the store instead of
 * from the response body — live-patched afterwards, unlike a response.
 *
 * Replace-per-conversation in one transaction: the fetch is the authoritative
 * membership list, so a message re-filed out of this conversation drops with the
 * write rather than lingering as a row nothing would ever remove.
 */
export async function seedConversationMessages(
  workspaceId: string,
  conversationId: string,
  messages: BoardPostMessage[]
): Promise<void> {
  await db.transaction("rw", [db.conversationMessages, db.pendingOperations], async () => {
    const pending = await readPendingReactions(db, workspaceId)
    await db.conversationMessages.where("[workspaceId+conversationId]").equals([workspaceId, conversationId]).delete()
    await db.conversationMessages.bulkPut(
      messages.map((message) => ({
        ...toCached(workspaceId, conversationId, message),
        reactions: pending(message.streamId, message.id, message.reactions) ?? {},
      }))
    )
  })
}

/**
 * Prune a conversation's backfilled rows to the membership a `conversation:updated`
 * event just named. The event is fresher than any fetch that seeded these rows, so
 * a message re-filed OUT drops here — without this the merged view's rail∪store
 * union would keep resurrecting it after the board snapshot pruned it.
 */
export async function pruneConversationMessagesToMembership(
  workspaceId: string,
  conversationId: string,
  memberIds: ReadonlySet<string>
): Promise<void> {
  await db.transaction("rw", db.conversationMessages, async () => {
    const rows = await db.conversationMessages
      .where("[workspaceId+conversationId]")
      .equals([workspaceId, conversationId])
      .toArray()
    const stale = rows.filter((row) => !memberIds.has(row.messageId))
    if (stale.length === 0) return
    await db.conversationMessages.bulkDelete(stale.map((row) => [workspaceId, row.messageId]))
  })
}

/** Drop every backfilled row of a conversation — an emptied conversation is no
 *  longer a card, so its cached bodies must go with it. */
export async function deleteConversationMessages(workspaceId: string, conversationId: string): Promise<void> {
  await db.conversationMessages.where("[workspaceId+conversationId]").equals([workspaceId, conversationId]).delete()
}

type ConversationMessagePatch = Partial<Omit<CachedConversationMessage, "messageId" | "conversationId" | "workspaceId">>

/**
 * Apply a live message patch (edit, delete, reaction, link preview) onto a
 * backfilled row. No-op when the row isn't cached — the sync handlers call this
 * for every stream message, and only a conversation the viewer has expanded has
 * rows here.
 */
export async function patchConversationMessage(
  workspaceId: string,
  messageId: string,
  patch: ConversationMessagePatch | ((row: CachedConversationMessage) => ConversationMessagePatch)
): Promise<void> {
  await db.transaction("rw", db.conversationMessages, async () => {
    const existing = await db.conversationMessages.get([workspaceId, messageId])
    if (!existing) return
    const fields = typeof patch === "function" ? patch(existing) : patch
    // A patch that changes nothing (a duplicate reaction, a re-delivered edit)
    // must not write: the `_cachedAt` bump alone wakes every liveQuery watching
    // this conversation.
    const changed = Object.entries(fields).some(
      ([key, value]) => !Object.is(existing[key as keyof CachedConversationMessage], value)
    )
    if (!changed) return
    await db.conversationMessages.put({ ...existing, ...fields, _cachedAt: Date.now() })
  })
}

// INV-9 exception, the workspace-store idiom: one module-level snapshot of the
// backfilled rows the board's first frame needs, read ONCE in bulk before the
// reveal. A card whose rail doesn't cover membership renders its older leads from
// this table, but its liveQuery is enabled only after `rail.resolved` and Dexie's
// first emission is always a tick after that — so those rows could never be in
// the revealed frame, and the card painted its projection window ("4 earlier")
// with the leads popping in after. The snapshot makes the value available
// synchronously at mount; the liveQuery owns it from its first emission on.
const snapshotByConversation = new Map<string, CachedConversationMessage[]>()

/**
 * Fill the snapshot for `conversationIds` from one bulk Dexie read. Only ABSENT
 * keys are written: a key already present came from a liveQuery emission (or an
 * earlier prime that a live emission has since refreshed) and is newer than
 * anything this read can produce. A conversation with no backfilled rows is
 * primed to an empty array — "primed" must mean "read", not "found something",
 * or the gate would wait forever on a card that legitimately has none.
 *
 * Bounded by the caller: the board primes the prewarmed cards' conversations only.
 */
export async function primeConversationMessages(workspaceId: string, conversationIds: string[]): Promise<void> {
  const missing = conversationIds.filter((id) => !snapshotByConversation.has(workspaceScopedKey(workspaceId, id)))
  if (missing.length === 0) return
  const rows = await db.conversationMessages
    .where("[workspaceId+conversationId]")
    .anyOf(missing.map((id) => [workspaceId, id]))
    .toArray()
  const byConversation = new Map<string, CachedConversationMessage[]>(missing.map((id) => [id, []]))
  for (const row of rows) byConversation.get(row.conversationId)?.push(row)
  for (const [id, conversationRows] of byConversation) {
    // Re-check: a liveQuery may have emitted for this conversation while the read
    // was in flight, and that value wins.
    const key = workspaceScopedKey(workspaceId, id)
    if (snapshotByConversation.has(key)) continue
    snapshotByConversation.set(key, conversationRows)
  }
}

/** Whether every one of `conversationIds` has been read into the snapshot. */
export function conversationMessagesPrimed(workspaceId: string, conversationIds: string[]): boolean {
  return conversationIds.every((id) => snapshotByConversation.has(workspaceScopedKey(workspaceId, id)))
}

/** Drop the snapshot — for tests, so a module-level map can't leak rows across
 *  cases, and for the account switch (a different account's boards). */
export function resetConversationMessageSnapshots(): void {
  snapshotByConversation.clear()
}

/**
 * A conversation's backfilled messages, live from IDB. Gated: `enabled: false`
 * touches no table, so it registers no Dexie subscription and never re-fires on
 * a write — a board full of collapsed cards pays nothing (the #1640 cost class).
 *
 * Before the liveQuery's first emission the primed snapshot is the value, so a
 * card enabled at reveal renders its older leads in that same frame rather than
 * a tick later. Once the liveQuery emits it owns the value and refreshes the
 * snapshot, keeping later mounts warm. A result counts only once it resolves
 * for the current workspace and conversation — the stamp keeps a key switch
 * from exposing the previous key's rows for one render and from writing them
 * into the new key's snapshot.
 */
export function useConversationBackfillMessages(
  workspaceId: string,
  conversationId: string,
  opts: { enabled: boolean }
): CachedConversationMessage[] {
  const enabled = opts.enabled
  const result = useLiveQuery(
    async () => ({
      forWorkspaceId: workspaceId,
      forConversationId: conversationId,
      rows: enabled
        ? await db.conversationMessages
            .where("[workspaceId+conversationId]")
            .equals([workspaceId, conversationId])
            .toArray()
        : EMPTY,
    }),
    [workspaceId, conversationId, enabled]
  )
  const rows =
    result && result.forWorkspaceId === workspaceId && result.forConversationId === conversationId
      ? result.rows
      : undefined
  useEffect(() => {
    if (!enabled || !rows) return
    snapshotByConversation.set(workspaceScopedKey(workspaceId, conversationId), rows)
  }, [workspaceId, conversationId, enabled, rows])
  if (!enabled) return EMPTY
  return rows ?? snapshotByConversation.get(workspaceScopedKey(workspaceId, conversationId)) ?? EMPTY
}

/**
 * The board's reveal-gate input for the backfill store: resolves once the
 * prewarmed cards' conversations have been read into the snapshot, so the cards
 * that render older leads have them in their first frame.
 *
 * Derived from the snapshot rather than latched: a workspace switch brings a
 * whole new id set, which must gate afresh. Un-revealing on a LATER id set (a
 * scroll, an added conversation) is `useBoardRevealLatch`'s job, not this gate's.
 */
export function useBoardBackfillPrimed(workspaceId: string, conversationIds: string[]): boolean {
  const key = conversationIds.join(",")
  const ids = useMemo(() => (key ? key.split(",") : []), [key])
  // The prime resolving mutates a module map, which no render observes on its
  // own — this is the re-read signal.
  const [, bumpPrimeGeneration] = useState(0)
  useEffect(() => {
    if (ids.length === 0) return
    let cancelled = false
    void primeConversationMessages(workspaceId, ids).then(() => {
      if (!cancelled) bumpPrimeGeneration((generation) => generation + 1)
    })
    return () => {
      cancelled = true
    }
  }, [workspaceId, ids])
  return conversationMessagesPrimed(workspaceId, ids)
}

/** Test alias — suites reset beside their `db.conversationMessages.clear()`. */
export const __resetConversationMessageSnapshots = resetConversationMessageSnapshots
