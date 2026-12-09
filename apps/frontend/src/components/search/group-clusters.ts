import { stripMarkdownToInline } from "@/lib/markdown/strip"
import type { MemoExplorerResult, SearchCluster } from "@/api"

export interface SearchStreamGroup {
  streamId: string
  clusters: SearchCluster[]
  memos: MemoExplorerResult[]
}

export function countClusterResults(clusters: readonly SearchCluster[]): number {
  return clusters.reduce((count, cluster) => count + Math.max(cluster.hits.length, 1), 0)
}

export function conversationTitles(clusters: readonly SearchCluster[]): Map<string, string> {
  return new Map(
    clusters.flatMap((cluster) => {
      const { conversation } = cluster
      if (!conversation) return []
      const title = stripMarkdownToInline(conversation.topicSummary ?? conversation.summary ?? "").trim()
      return title.length > 0 ? [[conversation.id, title] as const] : []
    })
  )
}

export function groupClustersByStream(
  clusters: readonly SearchCluster[],
  memos: readonly MemoExplorerResult[]
): SearchStreamGroup[] {
  const memosById = new Map(memos.map((memo) => [memo.memo.id, memo]))
  const groups = new Map<string, SearchStreamGroup>()
  const groupMemoIds = new Map<string, Set<string>>()

  for (const cluster of clusters) {
    let group = groups.get(cluster.streamId)
    if (!group) {
      group = { streamId: cluster.streamId, clusters: [], memos: [] }
      groups.set(cluster.streamId, group)
      groupMemoIds.set(cluster.streamId, new Set())
    }
    const seen = groupMemoIds.get(cluster.streamId)!
    group.clusters.push(cluster)
    for (const memoId of cluster.memoIds) {
      const memo = memosById.get(memoId)
      if (!memo || seen.has(memoId)) continue
      seen.add(memoId)
      group.memos.push(memo)
    }
  }

  return Array.from(groups.values())
}
