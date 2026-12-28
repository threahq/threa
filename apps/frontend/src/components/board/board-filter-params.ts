import {
  degradeBoardLens,
  BOARD_SCOPE_STREAM_TYPES,
  DEFAULT_BOARD_LENS,
  type BoardLens,
  type BoardScopeStreamType,
} from "@threahq/types"

export const BOARD_LENS_PARAM = "lens"

export const BOARD_SCOPE_PARAM = "in"

export const BOARD_EXCLUDE_SCOPE_PARAM = "not-in"

export const BOARD_TYPE_PARAM = "is"

export const BOARD_EXCLUDE_TYPE_PARAM = "not-is"

export const BOARD_LABEL_PARAM = "label"

export const BOARD_EXCLUDE_LABEL_PARAM = "not-label"

export const BOARD_ARCHIVED_PARAM = "archived"

export const BOARD_ARCHIVED_ON = "true"

export const BOARD_UNREAD_PARAM = "unread"

export const BOARD_UNREAD_ON = "true"

export const BOARD_DRAFTS_PARAM = "drafts"

export const BOARD_DRAFTS_ON = "true"

export const BOARD_FILTER_PARAMS = [
  BOARD_SCOPE_PARAM,
  BOARD_EXCLUDE_SCOPE_PARAM,
  BOARD_TYPE_PARAM,
  BOARD_EXCLUDE_TYPE_PARAM,
  BOARD_LABEL_PARAM,
  BOARD_EXCLUDE_LABEL_PARAM,
  BOARD_ARCHIVED_PARAM,
  BOARD_UNREAD_PARAM,
  BOARD_DRAFTS_PARAM,
] as const

export function parseLensParam(value: string | null): BoardLens {
  return degradeBoardLens(value)
}

export function clearFiltersSearch(search: string): string {
  const params = new URLSearchParams(search)
  for (const param of BOARD_FILTER_PARAMS) params.delete(param)
  params.set(BOARD_LENS_PARAM, DEFAULT_BOARD_LENS)
  return `?${params.toString()}`
}

export function parseIdListParam(value: string | null): string[] {
  if (!value) return []
  return Array.from(
    new Set(
      value
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean)
    )
  )
}

export function toggleInclude<T>(id: T, include: T[], exclude: T[]): { include: T[]; exclude: T[] } {
  if (include.includes(id)) return { include: include.filter((x) => x !== id), exclude }
  return { include: [...include, id], exclude: exclude.filter((x) => x !== id) }
}

export function toggleExclude<T>(id: T, include: T[], exclude: T[]): { include: T[]; exclude: T[] } {
  if (exclude.includes(id)) return { include, exclude: exclude.filter((x) => x !== id) }
  return { include: include.filter((x) => x !== id), exclude: [...exclude, id] }
}

function toSearch(params: URLSearchParams): string {
  const query = params.toString()
  return query ? `?${query}` : ""
}

function writeIdList(params: URLSearchParams, param: string, ids: string[]): void {
  if (ids.length > 0) params.set(param, ids.join(","))
  else params.delete(param)
}

export function unreadFocusSearch(search: string): string {
  const params = new URLSearchParams(search)
  params.set(BOARD_UNREAD_PARAM, BOARD_UNREAD_ON)
  return toSearch(params)
}

export function clearFiltersKeepingUnreadSearch(search: string): string {
  return unreadFocusSearch(clearFiltersSearch(search))
}

export function clearAxisSearch(search: string, param: string): string {
  const params = new URLSearchParams(search)
  params.delete(param)
  if (!params.has(BOARD_LENS_PARAM)) params.set(BOARD_LENS_PARAM, DEFAULT_BOARD_LENS)
  return toSearch(params)
}

export function clearUnreadSearch(search: string): string {
  return clearAxisSearch(search, BOARD_UNREAD_PARAM)
}

export function removeAxisValueSearch(search: string, param: string, value: string): string {
  const params = new URLSearchParams(search)
  const kept = parseIdListParam(params.get(param)).filter((v) => v !== value)
  writeIdList(params, param, kept)
  return toSearch(params)
}

export function parseTypeListParam(value: string | null): BoardScopeStreamType[] {
  if (!value) return []
  return Array.from(
    new Set(
      value
        .split(",")
        .map((t) => t.trim())
        .filter((t): t is BoardScopeStreamType => (BOARD_SCOPE_STREAM_TYPES as readonly string[]).includes(t))
    )
  )
}
