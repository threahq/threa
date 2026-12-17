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

export function hasBoardAxisFilters(selection: BoardViewSelection): boolean {
  return (
    selection.scopeStreamIds.length > 0 ||
    selection.scopeStreamTypes.length > 0 ||
    selection.scopeLabelIds.length > 0 ||
    selection.excludeStreamIds.length > 0 ||
    selection.excludeStreamTypes.length > 0 ||
    selection.excludeLabelIds.length > 0
  )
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
