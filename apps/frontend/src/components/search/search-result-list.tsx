import type { SearchRefinement } from "@threahq/types"
import type { MemoExplorerResult, SearchCluster, SearchResultItem } from "@/api"
import type { SearchResultDisplayMode } from "@/lib/search-result-display-mode"
import { SearchGroupedList } from "./search-grouped-list"
import { SearchRankedList } from "./search-ranked-list"
import type { SearchStreamGroup } from "./group-clusters"

interface SearchResultListProps {
  workspaceId: string
  displayMode: SearchResultDisplayMode
  clusters: SearchCluster[]
  memos: MemoExplorerResult[]
  groups: SearchStreamGroup[]
  terms: string[]
  activeResultId: string | null
  exploreHref: string
  collapsedStreamIds: ReadonlySet<string>
  onToggleStream: (streamId: string) => void
  onResultSelect: (result: SearchResultItem) => void
  onConversationSelect: (conversationId: string) => void
  onMemoSelect: (memoId: string) => void
  onRefine?: (refine: SearchRefinement) => void
  foldHits?: boolean
}

export function SearchResultList({
  workspaceId,
  displayMode,
  clusters,
  memos,
  groups,
  terms,
  activeResultId,
  exploreHref,
  collapsedStreamIds,
  onToggleStream,
  onResultSelect,
  onConversationSelect,
  onMemoSelect,
  onRefine,
  foldHits = false,
}: SearchResultListProps) {
  if (displayMode === "ranked") {
    return (
      <SearchRankedList
        workspaceId={workspaceId}
        clusters={clusters}
        memos={memos}
        terms={terms}
        activeResultId={activeResultId}
        exploreHref={exploreHref}
        foldHits={foldHits}
        onResultSelect={onResultSelect}
        onConversationSelect={onConversationSelect}
        onMemoSelect={onMemoSelect}
        onRefine={onRefine}
      />
    )
  }

  return (
    <SearchGroupedList
      workspaceId={workspaceId}
      groups={groups}
      terms={terms}
      activeResultId={activeResultId}
      exploreHref={exploreHref}
      collapsedStreamIds={collapsedStreamIds}
      onToggleStream={onToggleStream}
      foldHits={foldHits}
      onResultSelect={onResultSelect}
      onConversationSelect={onConversationSelect}
      onMemoSelect={onMemoSelect}
      onRefine={onRefine}
    />
  )
}
