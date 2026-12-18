import { useEffect, useMemo } from "react"
import { useLocation, useMatch } from "react-router-dom"
import { useAuth } from "@/auth"
import { useWorkspaceStreams, useWorkspaceStreamsSelect } from "@/stores/workspace-store"
import { hiddenStreamIds } from "@/lib/streams"
import {
  buildBoardHref,
  freshExactPath,
  getLastLocation,
  setLastLocation,
  sanitizeBoardSearch,
} from "@/lib/last-location"
import type { CachedStream } from "@/db"
import { withoutSettingsWindow } from "@/contexts/settings-context"

let coldLaunch = true

export function resetColdLaunchForTests(): void {
  coldLaunch = true
}

interface UseLastLocationResult {
  exactPath: string | null
  redirectStreamId: string | null
  boardHref: string | null
  shouldOpenSidebar: boolean
}

export function useLastLocation(workspaceId: string): UseLastLocationResult {
  const { user } = useAuth()
  const cachedStreams = useWorkspaceStreams(workspaceId)

  return useMemo(() => {
    const hidden = hiddenStreamIds(cachedStreams)
    const visibleStreams = cachedStreams.filter((stream) => !hidden.has(stream.id))
    const streams = visibleStreams.filter((stream) => !stream.archivedAt)
    const record = user ? getLastLocation(user.id, workspaceId) : null

    const exactPath = coldLaunch ? freshExactPath(record, workspaceId, Date.now()) : null
    if (exactPath) {
      return { exactPath, redirectStreamId: null, boardHref: null, shouldOpenSidebar: false }
    }

    if (record?.surface === "board" && record.board) {
      return {
        exactPath: null,
        redirectStreamId: null,
        boardHref: buildBoardHref(
          workspaceId,
          record.board,
          streams.map((s) => s.id)
        ),
        shouldOpenSidebar: false,
      }
    }

    const storedId = record?.streamId ?? null
    if (storedId) {
      const stillExists = visibleStreams.some((stream) => stream.id === storedId)
      if (stillExists) {
        return {
          exactPath: null,
          redirectStreamId: storedId,
          boardHref: null,
          shouldOpenSidebar: false,
        }
      }
      return {
        exactPath: null,
        redirectStreamId: streams.length > 0 ? getMostRecentStreamId(streams) : null,
        boardHref: null,
        shouldOpenSidebar: streams.length === 0,
      }
    }

    if (streams.length > 0) {
      return {
        exactPath: null,
        redirectStreamId: getMostRecentStreamId(streams),
        boardHref: null,
        shouldOpenSidebar: false,
      }
    }

    return {
      exactPath: null,
      redirectStreamId: null,
      boardHref: null,
      shouldOpenSidebar: true,
    }
  }, [user, workspaceId, cachedStreams])
}

export function usePersistLastLocation(workspaceId: string | undefined) {
  const { user } = useAuth()
  const streamMatch = useMatch("/w/:workspaceId/s/:streamId")
  const boardMatch = useMatch("/w/:workspaceId/board")
  const { pathname, search } = useLocation()
  const cachedStreams = useWorkspaceStreams(workspaceId ?? "")

  const streamId = streamMatch?.params.streamId
  const onBoard = boardMatch !== null
  const onHiddenStream = streamId !== undefined && hiddenStreamIds(cachedStreams).has(streamId)

  useEffect(() => {
    if (!user || !workspaceId) return
    if (pathname === `/w/${workspaceId}`) return
    coldLaunch = false
    if (pathname.startsWith(`/w/${workspaceId}/delegations/`) || pathname.startsWith(`/w/${workspaceId}/memos/`)) return
    if (onHiddenStream) return
    const params = new URLSearchParams(search)
    const kept = withoutSettingsWindow(params).toString()
    let exactSearch = search
    if (kept !== params.toString()) exactSearch = kept ? `?${kept}` : ""
    const persist = () => {
      const exact = { path: `${pathname}${exactSearch}`, at: Date.now() }
      const existing = getLastLocation(user.id, workspaceId)
      if (onBoard) {
        setLastLocation(user.id, workspaceId, {
          surface: "board",
          streamId: existing?.streamId ?? null,
          board: { search: sanitizeBoardSearch(search) },
          exact,
        })
        return
      }
      if (streamId) {
        setLastLocation(user.id, workspaceId, {
          surface: "stream",
          streamId,
          board: existing?.board ?? null,
          exact,
        })
        return
      }
      setLastLocation(user.id, workspaceId, {
        surface: existing?.surface ?? "stream",
        streamId: existing?.streamId ?? null,
        board: existing?.board ?? null,
        exact,
      })
    }
    persist()
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") persist()
    }
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => document.removeEventListener("visibilitychange", onVisibilityChange)
  }, [user, workspaceId, streamId, search, onBoard, pathname, onHiddenStream])
}

const selectStreamIdSignature = (streams: CachedStream[]) => streams.map((s) => s.id).join(",")

export function useLastBoardHref(workspaceId: string): string {
  const { user } = useAuth()
  const streamIdSignature = useWorkspaceStreamsSelect(workspaceId, selectStreamIdSignature)
  const onBoard = useMatch("/w/:workspaceId/board") !== null
  const { search } = useLocation()
  const stored = user ? getLastLocation(user.id, workspaceId)?.board : null
  const board = onBoard ? { search } : stored
  if (!board) return `/w/${workspaceId}/board`
  return buildBoardHref(workspaceId, board, streamIdSignature ? streamIdSignature.split(",") : [])
}

function getMostRecentStreamId(streams: CachedStream[]): string {
  const sorted = [...streams].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return sorted[0]?.id ?? streams[0].id
}
