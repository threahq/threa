import { useMemo } from "react"
import { isViewActive } from "@/components/board/board-saved-views"
import { useBoardSelection } from "@/hooks/use-board-selection"
import { useBoardViews } from "@/hooks/use-board-views"
import { hasBoardAxisFilters } from "@/lib/board/filter-state"

export function useActiveBoardView(workspaceId: string) {
  const { selection } = useBoardSelection()
  const { data, isFetched, isPaused } = useBoardViews(workspaceId)
  const views = useMemo(() => (data ? [...data].sort((a, b) => a.sortOrder - b.sortOrder) : []), [data])
  const activeView = views.find((view) => isViewActive(view, selection)) ?? null
  const viewsSettled = data !== undefined || isFetched || isPaused
  return { views, activeView, isHandPicked: viewsSettled && activeView === null && hasBoardAxisFilters(selection) }
}
