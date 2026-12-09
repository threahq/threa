import { Link, useLocation } from "react-router-dom"
import { ArrowLeft, ArrowRight, CircleDot, LayoutGrid } from "lucide-react"
import { useSidebar, usePreferencesOptional } from "@/contexts"
import { useWorkspaceStreamsSelect, type CachedStream } from "@/stores/workspace-store"
import { useBoardViews } from "@/hooks/use-board-views"
import { boardHomeHref } from "@/components/board/board-saved-views"
import {
  BOARD_UNREAD_ON,
  BOARD_UNREAD_PARAM,
  clearUnreadSearch,
  parseLensParam,
  unreadFocusSearch,
} from "@/components/board/board-filter-params"
import { UnreadBadge } from "@/components/unread-badge"
import { cn } from "@/lib/utils"
import { buildBoardHref, getLastLocation } from "@/lib/last-location"
import { isBoardPath } from "./board-sidebar-mode"

const ROW_BASE_CLASS = "flex items-center gap-2.5 rounded-lg px-4 py-2 text-sm font-medium transition-colors"
const ROW_CLASS = `${ROW_BASE_CLASS} text-muted-foreground hover:bg-muted/50`

const selectStreamIdSignature = (streams: CachedStream[]) => streams.map((s) => s.id).join(",")

interface ModeLinkRowProps {
  workspaceId: string
  userId: string | null
}

export function BoardUnreadRow({ workspaceId, unreadStreamCount }: { workspaceId: string; unreadStreamCount: number }) {
  const { collapseOnMobile } = useSidebar()
  const location = useLocation()
  const prefs = usePreferencesOptional()
  const { data: views } = useBoardViews(workspaceId)

  const onBoard = isBoardPath(location.pathname)
  const active = onBoard && new URLSearchParams(location.search).get(BOARD_UNREAD_PARAM) === BOARD_UNREAD_ON

  let to: string
  if (onBoard) {
    to = `${location.pathname}${active ? clearUnreadSearch(location.search) : unreadFocusSearch(location.search)}`
  } else {
    const home = boardHomeHref(
      workspaceId,
      prefs?.preferences?.boardDefaultViewId ?? null,
      views,
      parseLensParam(prefs?.preferences?.boardDefaultLens ?? null)
    )
    const [path, search] = home.split("?")
    to = `${path}${unreadFocusSearch(search ?? "")}`
  }

  return (
    <Link
      to={to}
      replace={onBoard}
      onClick={collapseOnMobile}
      aria-current={active ? "true" : undefined}
      className={cn(ROW_BASE_CLASS, active ? "bg-primary/10" : "text-muted-foreground hover:bg-muted/50")}
    >
      <CircleDot className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">Unread</span>
      {unreadStreamCount > 0 && <UnreadBadge count={unreadStreamCount} className="ml-auto" />}
    </Link>
  )
}

export function BoardLinkRow({ workspaceId, userId }: ModeLinkRowProps) {
  const { collapseOnMobile } = useSidebar()
  const streamIdSignature = useWorkspaceStreamsSelect(workspaceId, selectStreamIdSignature)

  const record = userId ? getLastLocation(userId, workspaceId) : null
  const boardHref = record?.board
    ? buildBoardHref(workspaceId, record.board, streamIdSignature ? streamIdSignature.split(",") : [])
    : `/w/${workspaceId}/board`

  return (
    <div className="mb-2 space-y-1">
      <Link to={boardHref} onClick={collapseOnMobile} className={ROW_CLASS}>
        <LayoutGrid className="h-4 w-4" />
        Board
        <ArrowRight className="ml-auto h-4 w-4" />
      </Link>
    </div>
  )
}

export function ChatsLinkRow({ workspaceId, userId }: ModeLinkRowProps) {
  const { collapseOnMobile } = useSidebar()

  const record = userId ? getLastLocation(userId, workspaceId) : null
  const chatsHref = record?.streamId ? `/w/${workspaceId}/s/${record.streamId}` : `/w/${workspaceId}`

  return (
    <div className="mb-2 space-y-1">
      <Link to={chatsHref} onClick={collapseOnMobile} className={ROW_CLASS}>
        <ArrowLeft className="h-4 w-4" />
        Chats
      </Link>
    </div>
  )
}
