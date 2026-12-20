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

export function narrowsBoardFeed(selection: BoardFeedSelection): boolean {
  return hasBoardAxisFilters(selection) || selection.unreadOnly || selection.draftsOnly
}
