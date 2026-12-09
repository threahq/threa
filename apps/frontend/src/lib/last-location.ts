import {
  BOARD_FILTER_PARAMS,
  BOARD_LENS_PARAM,
  BOARD_SCOPE_PARAM,
  parseIdListParam,
  parseLensParam,
} from "@/components/board/board-filter-params"

const STORAGE_PREFIX = "threa-last-location"
const LEGACY_STREAM_PREFIX = "threa-last-stream"

export type LastLocationSurface = "stream" | "board"

export interface LastLocationBoard {
  search: string
}

export interface LastLocationExact {
  path: string
  at: number
}

export interface LastLocation {
  surface: LastLocationSurface
  streamId: string | null
  board: LastLocationBoard | null
  exact?: LastLocationExact
}

export const EXACT_RESTORE_WINDOW_MS = 30 * 60 * 1000

function key(userId: string, workspaceId: string): string {
  return `${STORAGE_PREFIX}:${userId}:${workspaceId}`
}

function legacyKey(userId: string, workspaceId: string): string {
  return `${LEGACY_STREAM_PREFIX}:${userId}:${workspaceId}`
}

export function sanitizeBoardSearch(search: string): string {
  const src = new URLSearchParams(search)
  const out = new URLSearchParams()
  const lens = src.get(BOARD_LENS_PARAM)
  if (lens !== null) out.set(BOARD_LENS_PARAM, parseLensParam(lens))
  for (const param of BOARD_FILTER_PARAMS) {
    for (const value of src.getAll(param)) out.append(param, value)
  }
  const query = out.toString()
  return query ? `?${query}` : ""
}

function parseRecord(raw: string): LastLocation | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== "object" || parsed === null) return null
  const record = parsed as Record<string, unknown>
  if (record.surface !== "stream" && record.surface !== "board") return null
  if (record.streamId !== null && typeof record.streamId !== "string") return null

  let board: LastLocationBoard | null = null
  if (record.board !== null && record.board !== undefined) {
    if (typeof record.board !== "object") return null
    const b = record.board as Record<string, unknown>
    if (typeof b.search !== "string") return null
    board = { search: b.search }
  }

  let exact: LastLocationExact | undefined
  if (record.exact !== null && record.exact !== undefined && typeof record.exact === "object") {
    const e = record.exact as Record<string, unknown>
    if (typeof e.path === "string" && typeof e.at === "number") {
      exact = { path: e.path, at: e.at }
    }
  }

  return {
    surface: record.surface,
    streamId: (record.streamId as string | null) ?? null,
    board,
    ...(exact ? { exact } : {}),
  }
}

export function getLastLocation(userId: string, workspaceId: string): LastLocation | null {
  try {
    const raw = localStorage.getItem(key(userId, workspaceId))
    const record = raw ? parseRecord(raw) : null
    if (record) return record

    const legacy = localStorage.getItem(legacyKey(userId, workspaceId))
    if (legacy) return { surface: "stream", streamId: legacy, board: null }
    return null
  } catch {
    return null
  }
}

export function setLastLocation(userId: string, workspaceId: string, location: LastLocation): void {
  try {
    const record: LastLocation = {
      surface: location.surface,
      streamId: location.streamId,
      board: location.board ? { search: sanitizeBoardSearch(location.board.search) } : null,
      ...(location.exact ? { exact: location.exact } : {}),
    }
    localStorage.setItem(key(userId, workspaceId), JSON.stringify(record))
    localStorage.removeItem(legacyKey(userId, workspaceId))
  } catch {}
}

function sweepStaleStreamScope(search: string, knownStreamIds: readonly string[]): string {
  if (knownStreamIds.length === 0) return search
  const params = new URLSearchParams(search)
  const known = new Set(knownStreamIds)
  const raw = params.get(BOARD_SCOPE_PARAM)
  if (raw != null) {
    const kept = parseIdListParam(raw).filter((id) => known.has(id))
    if (kept.length > 0) params.set(BOARD_SCOPE_PARAM, kept.join(","))
    else params.delete(BOARD_SCOPE_PARAM)
  }
  const query = params.toString()
  return query ? `?${query}` : ""
}

export function freshExactPath(record: LastLocation | null, workspaceId: string, now: number): string | null {
  const exact = record?.exact
  if (!exact) return null
  if (now - exact.at > EXACT_RESTORE_WINDOW_MS) return null
  const prefix = `/w/${workspaceId}`
  if (!exact.path.startsWith(`${prefix}/`)) return null
  const rest = exact.path.slice(prefix.length)
  if (rest === "/" || rest.startsWith("/?")) return null
  return exact.path
}

export function buildBoardHref(
  workspaceId: string,
  board: LastLocationBoard,
  knownStreamIds: readonly string[]
): string {
  const search = sweepStaleStreamScope(sanitizeBoardSearch(board.search), knownStreamIds)
  return `/w/${workspaceId}/board${search}`
}
