import { collectMemoEmbedIds } from "@threahq/prosemirror"
import type { JSONContent, MemoEmbedSummary } from "@threahq/types"
import type { PoolClient } from "pg"
import { MemoRepository } from "@threahq/memory"
import type { Querier } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { StreamRepository } from "../streams"
import { threaMemoryQueries } from "./threa-memory-queries"

export async function resolveMemoEmbedSummaries(
  db: Querier,
  workspaceId: string,
  contentJson: JSONContent,
  citingRootStreamId: string
): Promise<MemoEmbedSummary[]> {
  const memoIds = collectMemoEmbedIds(contentJson)
  if (memoIds.length === 0) return []

  const byId = await MemoRepository.findEmbedSummaries(db, threaMemoryQueries, workspaceId, memoIds, citingRootStreamId)
  return memoIds.map((id) => byId.get(id)).filter((summary): summary is MemoEmbedSummary => summary !== undefined)
}

export async function resolveMemoSummariesByStream(
  db: Querier,
  workspaceId: string,
  memoIdsByStreamId: Map<string, Iterable<string>>
): Promise<Map<string, Map<string, MemoEmbedSummary>>> {
  const result = new Map<string, Map<string, MemoEmbedSummary>>()
  if (memoIdsByStreamId.size === 0) return result

  const streamIds = [...memoIdsByStreamId.keys()]
  const streams = await StreamRepository.findByIds(db, workspaceId, streamIds)
  const rootByStreamId = new Map(streams.map((s) => [s.id, s.rootStreamId ?? s.id]))

  const idsByRoot = new Map<string, Set<string>>()
  for (const [streamId, ids] of memoIdsByStreamId) {
    const root = rootByStreamId.get(streamId) ?? streamId
    const bucket = idsByRoot.get(root) ?? new Set<string>()
    for (const id of ids) bucket.add(id)
    idsByRoot.set(root, bucket)
  }

  const summariesByRoot = await MemoRepository.findEmbedSummariesByRoot(
    db,
    threaMemoryQueries,
    workspaceId,
    [...idsByRoot].flatMap(([citingRootStreamId, ids]) => [...ids].map((memoId) => ({ memoId, citingRootStreamId })))
  )

  for (const streamId of streamIds) {
    const root = rootByStreamId.get(streamId) ?? streamId
    result.set(streamId, summariesByRoot.get(root) ?? new Map())
  }
  return result
}

export async function resolveMemoEmbedSummariesForMessages(
  db: Querier,
  workspaceId: string,
  messages: Array<{ id: string; streamId: string; contentJson: JSONContent }>
): Promise<Map<string, MemoEmbedSummary[]>> {
  const byMessage = new Map<string, string[]>()
  for (const message of messages) {
    const ids = collectMemoEmbedIds(message.contentJson)
    if (ids.length > 0) byMessage.set(message.id, ids)
  }
  const result = new Map<string, MemoEmbedSummary[]>()
  if (byMessage.size === 0) return result

  const memoIdsByStreamId = new Map<string, Set<string>>()
  for (const message of messages) {
    const ids = byMessage.get(message.id)
    if (!ids) continue
    const bucket = memoIdsByStreamId.get(message.streamId) ?? new Set<string>()
    for (const id of ids) bucket.add(id)
    memoIdsByStreamId.set(message.streamId, bucket)
  }
  const summariesByStream = await resolveMemoSummariesByStream(db, workspaceId, memoIdsByStreamId)

  for (const message of messages) {
    const ids = byMessage.get(message.id)
    if (!ids) continue
    const summaries = summariesByStream.get(message.streamId)
    if (!summaries) continue
    const resolved = ids.map((id) => summaries.get(id)).filter((s): s is MemoEmbedSummary => s !== undefined)
    if (resolved.length > 0) result.set(message.id, resolved)
  }
  return result
}

export async function publishMemoCardUpdates(
  client: PoolClient,
  workspaceId: string,
  memoIds: string[]
): Promise<void> {
  const citations = await MemoRepository.findCitingStreamIds(client, workspaceId, memoIds)
  if (citations.length === 0) return

  const memoIdsByStreamId = new Map<string, string[]>()
  for (const { memoId, streamId } of citations) {
    memoIdsByStreamId.set(streamId, [...(memoIdsByStreamId.get(streamId) ?? []), memoId])
  }
  const summariesByStream = await resolveMemoSummariesByStream(client, workspaceId, memoIdsByStreamId)
  const entries = citations.flatMap(({ memoId, streamId }) => {
    const summary = summariesByStream.get(streamId)?.get(memoId)
    return summary ? [{ eventType: "memo:updated" as const, payload: { workspaceId, streamId, memoId, summary } }] : []
  })
  if (entries.length > 0) await OutboxRepository.insertMany(client, entries)
}
