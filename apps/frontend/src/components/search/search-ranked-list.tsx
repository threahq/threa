import { useMemo } from "react"
import type { SearchRefinement } from "@threahq/types"
import { useActors } from "@/hooks/use-actors"
import type { MemoExplorerResult, SearchCluster, SearchResultItem } from "@/api"
import { ClusterRow } from "./cluster-row"
import { useClusterExpansion } from "./use-cluster-expansion"
import { useSearchStreamLabels } from "./use-search-stream-labels"

interface SearchRankedListProps {
  workspaceId: string
  clusters: SearchCluster[]
  memos: MemoExplorerResult[]
  terms: string[]
  activeResultId: string | null
  exploreHref: string
  onResultSelect: (result: SearchResultItem) => void
  onConversationSelect: (conversationId: string) => void
  onMemoSelect: (memoId: string) => void
  onRefine?: (refine: SearchRefinement) => void
  foldHits?: boolean
}

export function SearchRankedList({
  workspaceId,
  clusters,
  memos,
  terms,
  activeResultId,
  exploreHref,
  onResultSelect,
  onConversationSelect,
  onMemoSelect,
  onRefine,
  foldHits = false,
}: SearchRankedListProps) {
  const { getActorName } = useActors(workspaceId)
  const streamIds = useMemo(() => clusters.map((cluster) => cluster.streamId), [clusters])
  const streamLabels = useSearchStreamLabels(workspaceId, streamIds)
  const memosById = useMemo(() => new Map(memos.map((memo) => [memo.memo.id, memo])), [memos])
  const expansion = useClusterExpansion(clusters, activeResultId)

  return (
    <ul className="flex flex-col gap-1.5">
      {clusters.map((cluster) => (
        <ClusterRow
          key={expansion.key(cluster)}
          workspaceId={workspaceId}
          cluster={cluster}
          memos={cluster.memoIds.flatMap((id) => memosById.get(id) ?? [])}
          terms={terms}
          activeResultId={activeResultId}
          exploreHref={exploreHref}
          streamLabels={streamLabels}
          getActorName={getActorName}
          showStreamLabel
          expanded={expansion.isExpanded(cluster)}
          onExpand={() => expansion.expand(cluster)}
          foldHits={foldHits}
          onResultSelect={onResultSelect}
          onConversationSelect={onConversationSelect}
          onMemoSelect={onMemoSelect}
          onRefine={onRefine}
        />
      ))}
    </ul>
  )
}
