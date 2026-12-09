import Dexie from "dexie"
import { useLiveQuery } from "dexie-react-hooks"
import { db, type CachedStreamContextItem } from "@/db"
import { getPerfCapture } from "@/lib/perf/capture"
import {
  MESSAGE_BODY_CONTEXT_CATEGORIES,
  streamContextItemKey,
  type StreamContextItem,
  type StreamContextScope,
} from "@threahq/types"

export type { CachedStreamContextItem }

export function contextGroupRef(item: Pick<StreamContextItem, "category" | "groupKey">): string {
  return `${item.category}:${item.groupKey}`
}

function toCached(workspaceId: string, rootStreamId: string, item: StreamContextItem): CachedStreamContextItem {
  return {
    ...item,
    workspaceId,
    rootStreamId,
    groupRef: contextGroupRef(item),
    _cachedAt: Date.now(),
  }
}

function scopeIndex(scope: StreamContextScope, streamId: string, rootStreamId: string) {
  return scope === "tree"
    ? (["[workspaceId+rootStreamId+occurredAt]", rootStreamId] as const)
    : (["[workspaceId+streamId+occurredAt]", streamId] as const)
}

export async function readStreamContextRows(
  workspaceId: string,
  streamId: string,
  rootStreamId: string,
  scope: StreamContextScope
): Promise<CachedStreamContextItem[]> {
  const [index, anchor] = scopeIndex(scope, streamId, rootStreamId)
  return db.streamContextItems
    .where(index)
    .between([workspaceId, anchor, Dexie.minKey], [workspaceId, anchor, Dexie.maxKey])
    .reverse()
    .toArray()
}

export function useStreamContextRows(
  workspaceId: string,
  streamId: string,
  rootStreamId: string,
  scope: StreamContextScope
): CachedStreamContextItem[] | undefined {
  const result = useLiveQuery(
    async () => ({
      forWorkspaceId: workspaceId,
      forStreamId: streamId,
      forRootStreamId: rootStreamId,
      forScope: scope,
      rows: await readStreamContextRows(workspaceId, streamId, rootStreamId, scope),
    }),
    [workspaceId, streamId, rootStreamId, scope]
  )
  if (
    !result ||
    result.forWorkspaceId !== workspaceId ||
    result.forStreamId !== streamId ||
    result.forRootStreamId !== rootStreamId ||
    result.forScope !== scope
  ) {
    return undefined
  }
  return result.rows
}

export function useStreamContextOccurrences(
  workspaceId: string,
  streamId: string,
  rootStreamId: string,
  scope: StreamContextScope,
  groupRef: string | null
): CachedStreamContextItem[] | undefined {
  const result = useLiveQuery(async () => {
    const stamp = {
      forWorkspaceId: workspaceId,
      forStreamId: streamId,
      forRootStreamId: rootStreamId,
      forScope: scope,
      forGroupRef: groupRef,
    }
    if (!groupRef) return { ...stamp, rows: [] }
    const rows = await db.streamContextItems
      .where("[workspaceId+groupRef+occurredAt]")
      .between([workspaceId, groupRef, Dexie.minKey], [workspaceId, groupRef, Dexie.maxKey])
      .reverse()
      .toArray()
    return {
      ...stamp,
      rows: rows.filter((row) => row.rootStreamId === rootStreamId && (scope === "tree" || row.streamId === streamId)),
    }
  }, [workspaceId, streamId, rootStreamId, scope, groupRef])
  if (
    !result ||
    result.forWorkspaceId !== workspaceId ||
    result.forStreamId !== streamId ||
    result.forRootStreamId !== rootStreamId ||
    result.forScope !== scope ||
    result.forGroupRef !== groupRef
  ) {
    return undefined
  }
  return result.rows
}

export async function seedStreamContextItems(
  workspaceId: string,
  rootStreamId: string,
  items: StreamContextItem[],
  docWindow?: StreamContextDocWindow
): Promise<void> {
  if (items.length === 0 && !docWindow) return
  await db.transaction("rw", db.streamContextItems, async () => {
    if (docWindow) await dropOmittedDocRows(workspaceId, rootStreamId, items, docWindow)
    if (items.length > 0) {
      await db.streamContextItems.bulkPut(items.map((item) => toCached(workspaceId, rootStreamId, item)))
    }
  })
}

export interface StreamContextDocWindow {
  streamId: string
  scope: StreamContextScope
  newerThan: string | null
  atOrOlderThan: string | null
  seenDocGroupRefs: readonly string[]
  requestedAt: number
}

async function dropOmittedDocRows(
  workspaceId: string,
  rootStreamId: string,
  items: StreamContextItem[],
  window: StreamContextDocWindow
): Promise<void> {
  const kept = new Set([...window.seenDocGroupRefs, ...items.map(contextGroupRef)])
  const [index, anchor] = scopeIndex(window.scope, window.streamId, rootStreamId)
  const stale = await db.streamContextItems
    .where(index)
    .between(
      [workspaceId, anchor, window.newerThan ?? Dexie.minKey],
      [workspaceId, anchor, window.atOrOlderThan ?? Dexie.maxKey],
      false,
      true
    )
    .filter((row) => row.category === "doc" && !kept.has(row.groupRef) && row._cachedAt < window.requestedAt)
    .primaryKeys()
  if (stale.length > 0) await db.streamContextItems.bulkDelete(stale)
}

export async function putLocalContextRows(rows: CachedStreamContextItem[]): Promise<void> {
  if (rows.length === 0) return
  getPerfCapture().count("stream.idbTransaction")
  await db.transaction("rw", db.streamContextItems, async () => {
    const existing = await db.streamContextItems.bulkGet(rows.map((row) => [row.workspaceId, row.key]))
    const writable = rows.filter((_, index) => {
      const prior = existing[index]
      return !prior || prior._status === "pending"
    })
    if (writable.length === 0) return
    await db.streamContextItems.bulkPut(writable.map((row) => ({ ...row, _status: "pending" as const })))
  })
}

function supersedes(row: Pick<CachedStreamContextItem, "anchorEventId">, prior: CachedStreamContextItem | undefined) {
  if (!prior?.anchorEventId || !row.anchorEventId) return true
  if (row.anchorEventId === prior.anchorEventId) return prior._status === "pending"
  return row.anchorEventId > prior.anchorEventId
}

export async function putMovedDocContextRows(rows: CachedStreamContextItem[]): Promise<void> {
  if (rows.length === 0) return
  await db.transaction("rw", db.streamContextItems, async () => {
    const existing = await db.streamContextItems.bulkGet(rows.map((row) => [row.workspaceId, row.key]))
    const writable = rows.filter((row, index) => supersedes(row, existing[index]))
    if (writable.length === 0) return
    await db.streamContextItems.bulkPut(writable.map((row) => ({ ...row, _status: "pending" as const })))
  })
}

export async function dropMovedDocContextRow(
  workspaceId: string,
  hostStreamId: string,
  docId: string,
  movedEventId: string
): Promise<void> {
  const key = streamContextItemKey({ category: "doc", refId: docId, sourceMessageId: null })
  await db.transaction("rw", db.streamContextItems, async () => {
    const row = await db.streamContextItems.get([workspaceId, key])
    if (row?.streamId === hostStreamId && supersedes({ anchorEventId: movedEventId }, row)) {
      await db.streamContextItems.delete([workspaceId, key])
    }
  })
}

export async function deleteContextRowsForMessage(workspaceId: string, messageId: string): Promise<void> {
  await db.streamContextItems.where("[workspaceId+sourceMessageId]").equals([workspaceId, messageId]).delete()
}

export async function replaceContextRowsForMessage(
  workspaceId: string,
  messageId: string,
  rows: CachedStreamContextItem[]
): Promise<void> {
  await db.transaction("rw", db.streamContextItems, async () => {
    const existing = await db.streamContextItems
      .where("[workspaceId+sourceMessageId]")
      .equals([workspaceId, messageId])
      .toArray()
    const existingByKey = new Map(existing.map((row) => [row.key, row]))
    const nextKeys = new Set(rows.map((row) => row.key))

    const removed = existing.filter(
      (row) => (MESSAGE_BODY_CONTEXT_CATEGORIES as readonly string[]).includes(row.category) && !nextKeys.has(row.key)
    )
    if (removed.length > 0) await db.streamContextItems.bulkDelete(removed.map((row) => [workspaceId, row.key]))

    const merged = rows.map((row) => {
      const prior = existingByKey.get(row.key)
      if (!prior || prior._status === "pending") return { ...row, _status: "pending" as const }
      return {
        ...prior,
        snippet: row.snippet,
        occurredAt: row.occurredAt,
        streamId: row.streamId,
        rootStreamId: row.rootStreamId,
        _cachedAt: row._cachedAt,
      }
    })
    await db.streamContextItems.bulkPut(merged)
  })
}

export async function reparentContextRows(
  workspaceId: string,
  messageIds: string[],
  streamId: string,
  rootStreamId: string
): Promise<void> {
  if (messageIds.length === 0) return
  await db.streamContextItems
    .where("[workspaceId+sourceMessageId]")
    .anyOf(messageIds.map((messageId) => [workspaceId, messageId]))
    .modify({ streamId, rootStreamId })
}
