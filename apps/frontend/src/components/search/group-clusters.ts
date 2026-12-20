import { stripMarkdownToInline } from "@/lib/markdown/strip"
import type { SearchCluster } from "@/api"

export interface SearchStreamGroup {
  streamId: string
  clusters: SearchCluster[]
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

export function groupClustersByStream(clusters: readonly SearchCluster[]): SearchStreamGroup[] {
  const groups = new Map<string, SearchStreamGroup>()

  for (const cluster of clusters) {
    let group = groups.get(cluster.streamId)
    if (!group) {
      group = { streamId: cluster.streamId, clusters: [] }
      groups.set(cluster.streamId, group)
    }
    group.clusters.push(cluster)
  }

  return Array.from(groups.values())
}
