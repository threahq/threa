import { DEFAULT_BOARD_LENS } from "@threahq/types"
import { parseIdListParam } from "@/components/board/board-filter-params"
import type { BoardFeedSelection } from "./filter-state"

export const STREAM_BOARD_PARAM = "board"

export const STREAM_VIEWS = ["timeline", "board"] as const
export type StreamView = (typeof STREAM_VIEWS)[number]

function boardStreamIds(params: URLSearchParams): string[] {
  return parseIdListParam(params.get(STREAM_BOARD_PARAM))
}

function setBoardStreamIds(params: URLSearchParams, ids: readonly string[]): void {
  if (ids.length > 0) params.set(STREAM_BOARD_PARAM, ids.join(","))
  else params.delete(STREAM_BOARD_PARAM)
}

export function streamViewOf(params: URLSearchParams, streamId: string): StreamView {
  return boardStreamIds(params).includes(streamId) ? "board" : "timeline"
}

export function withStreamView(params: URLSearchParams, streamId: string, view: StreamView): URLSearchParams {
  const ids = boardStreamIds(params).filter((id) => id !== streamId)
  if (view === "board") ids.push(streamId)
  const next = new URLSearchParams(params)
  setBoardStreamIds(next, ids)
  return next
}

export function keepStreamViewsOf(params: URLSearchParams, shownStreamIds: readonly string[]): void {
  if (!params.has(STREAM_BOARD_PARAM)) return
  setBoardStreamIds(
    params,
    boardStreamIds(params).filter((id) => shownStreamIds.includes(id))
  )
}

export function streamBoardSelection(streamId: string): BoardFeedSelection {
  return {
    lens: DEFAULT_BOARD_LENS,
    scopeStreamIds: [streamId],
    excludeStreamIds: [],
    scopeStreamTypes: [],
    excludeStreamTypes: [],
    scopeLabelIds: [],
    excludeLabelIds: [],
    showArchived: true,
    unreadOnly: false,
    draftsOnly: false,
  }
}
