import { DEFAULT_BOARD_LENS, type BoardLens, type BoardScopeStreamType } from "@threahq/types"

export interface BoardViewSelection {
  lens: BoardLens
  scopeStreamIds: string[]
  scopeStreamTypes: BoardScopeStreamType[]
  scopeLabelIds: string[]
  excludeStreamIds: string[]
  excludeStreamTypes: BoardScopeStreamType[]
  excludeLabelIds: string[]
}

export function boardAxisFilterCount(selection: BoardViewSelection): number {
  return (
    selection.scopeStreamIds.length +
    selection.scopeStreamTypes.length +
    selection.scopeLabelIds.length +
    selection.excludeStreamIds.length +
    selection.excludeStreamTypes.length +
    selection.excludeLabelIds.length
  )
}

export function hasBoardAxisFilters(selection: BoardViewSelection): boolean {
  return boardAxisFilterCount(selection) > 0
}

export function isBoardFiltered(selection: BoardViewSelection): boolean {
  return selection.lens !== DEFAULT_BOARD_LENS || hasBoardAxisFilters(selection)
}

export interface BoardFeedSelection extends BoardViewSelection {
  showArchived: boolean
  unreadOnly: boolean
  draftsOnly: boolean
}

export const UNFILTERED_BOARD: BoardFeedSelection = {
  lens: DEFAULT_BOARD_LENS,
  scopeStreamIds: [],
  scopeStreamTypes: [],
  scopeLabelIds: [],
  excludeStreamIds: [],
  excludeStreamTypes: [],
  excludeLabelIds: [],
  showArchived: false,
  unreadOnly: false,
  draftsOnly: false,
}

export function narrowsBoardFeed(selection: BoardFeedSelection): boolean {
  return hasBoardAxisFilters(selection) || selection.unreadOnly || selection.draftsOnly
}

export type BoardFeedSurface = "page" | "stream"

export function boardViewKey(surface: BoardFeedSurface, selection: BoardFeedSelection): string {
  const idsOf = (ids: readonly string[]) => [...ids].sort().join(",")
  return [
    surface,
    selection.lens,
    idsOf(selection.scopeStreamIds),
    idsOf(selection.scopeStreamTypes),
    idsOf(selection.scopeLabelIds),
    idsOf(selection.excludeStreamIds),
    idsOf(selection.excludeStreamTypes),
    idsOf(selection.excludeLabelIds),
    selection.showArchived ? "archived" : "",
    selection.unreadOnly ? "unread" : "",
    selection.draftsOnly ? "drafts" : "",
  ].join("|")
}
