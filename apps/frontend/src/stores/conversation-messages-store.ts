import { useEffect, useMemo, useState } from "react"
import { useLiveQuery } from "dexie-react-hooks"
import { db, type CachedConversationMessage } from "@/db"
import type { BoardPostMessage } from "@threahq/types"
import { workspaceScopedKey } from "@/lib/workspace-scoped-key"
import { transactionWithPendingReactions } from "@/sync/pending-reactions"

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

export async function seedConversationMessages(
  workspaceId: string,
  conversationId: string,
  messages: BoardPostMessage[]
): Promise<void> {
  await transactionWithPendingReactions(db, workspaceId, [db.conversationMessages], async (pending) => {
    await db.conversationMessages.where("[workspaceId+conversationId]").equals([workspaceId, conversationId]).delete()
    await db.conversationMessages.bulkPut(
      messages.map((message) => ({
        ...toCached(workspaceId, conversationId, message),
        reactions: pending(message.id, message.reactions) ?? {},
      }))
    )
  })
}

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

export async function deleteConversationMessages(workspaceId: string, conversationId: string): Promise<void> {
  await db.conversationMessages.where("[workspaceId+conversationId]").equals([workspaceId, conversationId]).delete()
}

type ConversationMessagePatch = Partial<Omit<CachedConversationMessage, "messageId" | "conversationId" | "workspaceId">>

export async function patchConversationMessage(
  workspaceId: string,
  messageId: string,
  patch: ConversationMessagePatch | ((row: CachedConversationMessage) => ConversationMessagePatch)
): Promise<void> {
  await db.transaction("rw", db.conversationMessages, async () => {
    const existing = await db.conversationMessages.get([workspaceId, messageId])
    if (!existing) return
    const fields = typeof patch === "function" ? patch(existing) : patch
    const changed = Object.entries(fields).some(
      ([key, value]) => !Object.is(existing[key as keyof CachedConversationMessage], value)
    )
    if (!changed) return
    await db.conversationMessages.put({ ...existing, ...fields, _cachedAt: Date.now() })
  })
}

const snapshotByConversation = new Map<string, CachedConversationMessage[]>()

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
    const key = workspaceScopedKey(workspaceId, id)
    if (snapshotByConversation.has(key)) continue
    snapshotByConversation.set(key, conversationRows)
  }
}

export function conversationMessagesPrimed(workspaceId: string, conversationIds: string[]): boolean {
  return conversationIds.every((id) => snapshotByConversation.has(workspaceScopedKey(workspaceId, id)))
}

export function resetConversationMessageSnapshots(): void {
  snapshotByConversation.clear()
}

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

export function useBoardBackfillPrimed(workspaceId: string, conversationIds: string[]): boolean {
  const key = conversationIds.join(",")
  const ids = useMemo(() => (key ? key.split(",") : []), [key])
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
