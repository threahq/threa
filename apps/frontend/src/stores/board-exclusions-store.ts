import { useMemo } from "react"
import { useLiveQuery } from "dexie-react-hooks"
import { db, getActiveDb, type ThreaDatabase } from "@/db"

export function useBoardHiddenConversations(workspaceId: string): Map<string, number> {
  const result = useLiveQuery(
    async () => ({
      forWorkspaceId: workspaceId,
      rows: await db.boardHiddenConversations.where("workspaceId").equals(workspaceId).toArray(),
    }),
    [workspaceId]
  )
  const rows = result?.forWorkspaceId === workspaceId ? result.rows : undefined
  return useMemo(() => new Map((rows ?? []).map((row) => [row.id, row.hiddenAt])), [rows])
}

export function useBoardMutedStreamIds(workspaceId: string): Set<string> {
  const result = useLiveQuery(
    async () => ({
      forWorkspaceId: workspaceId,
      rows: await db.boardMutedStreams.where("workspaceId").equals(workspaceId).toArray(),
    }),
    [workspaceId]
  )
  const rows = result?.forWorkspaceId === workspaceId ? result.rows : undefined
  return useMemo(() => new Set((rows ?? []).map((row) => row.id)), [rows])
}

export interface BoardExclusionsSeed {
  hiddenConversations: { conversationId: string; hiddenAt: string }[]
  mutedStreamIds: string[]
}

export async function seedBoardExclusions(
  workspaceId: string,
  seed: BoardExclusionsSeed,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  const cachedAt = Date.now()
  await database.transaction("rw", database.boardHiddenConversations, database.boardMutedStreams, async () => {
    const [staleHidden, staleMuted] = await Promise.all([
      database.boardHiddenConversations.where("workspaceId").equals(workspaceId).primaryKeys(),
      database.boardMutedStreams.where("workspaceId").equals(workspaceId).primaryKeys(),
    ])
    await Promise.all([
      database.boardHiddenConversations.bulkDelete(staleHidden),
      database.boardMutedStreams.bulkDelete(staleMuted),
    ])
    await database.boardHiddenConversations.bulkPut(
      seed.hiddenConversations.map((row) => ({
        id: row.conversationId,
        workspaceId,
        hiddenAt: Date.parse(row.hiddenAt),
        _cachedAt: cachedAt,
      }))
    )
    await database.boardMutedStreams.bulkPut(
      seed.mutedStreamIds.map((streamId) => ({ id: streamId, workspaceId, _cachedAt: cachedAt }))
    )
  })
}

export async function putHidden(workspaceId: string, conversationId: string, hiddenAt: number): Promise<void> {
  await db.boardHiddenConversations.put({ id: conversationId, workspaceId, hiddenAt, _cachedAt: Date.now() })
}

export async function deleteHidden(workspaceId: string, conversationId: string): Promise<void> {
  await db.boardHiddenConversations.delete([workspaceId, conversationId])
}

export async function putMuted(workspaceId: string, streamId: string): Promise<void> {
  await db.boardMutedStreams.put({ id: streamId, workspaceId, _cachedAt: Date.now() })
}

export async function deleteMuted(workspaceId: string, streamId: string): Promise<void> {
  await db.boardMutedStreams.delete([workspaceId, streamId])
}
