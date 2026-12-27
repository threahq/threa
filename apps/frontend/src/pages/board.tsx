import { useEffect, useRef, useState } from "react"
import { ComposeIcon } from "@/components/icons"
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom"
import { usePreferencesOptional } from "@/contexts"
import { useNewMessage } from "@/components/composer/use-new-message"
import { BoardFeed, type BoardFeedHandle } from "@/components/board/board-feed"
import { registerComposeOnPosted, setBoardFlash, takePostedWhileAway } from "@/stores/board-flash-store"
import { boardHomeHref } from "@/components/board/board-saved-views"
import { BoardHeader } from "@/components/board/board-header"
import { useBoardViews } from "@/hooks/use-board-views"
import { boardViewKey, narrowsBoardFeed, type BoardFeedSelection } from "@/lib/board/filter-state"
import { clearBoardPlace } from "@/lib/board/place-storage"
import {
  BOARD_LENS_PARAM,
  BOARD_SCOPE_PARAM,
  BOARD_TYPE_PARAM,
  BOARD_LABEL_PARAM,
  BOARD_EXCLUDE_SCOPE_PARAM,
  BOARD_EXCLUDE_TYPE_PARAM,
  BOARD_EXCLUDE_LABEL_PARAM,
  BOARD_ARCHIVED_PARAM,
  BOARD_ARCHIVED_ON,
  BOARD_UNREAD_PARAM,
  BOARD_UNREAD_ON,
  BOARD_DRAFTS_PARAM,
  BOARD_DRAFTS_ON,
  clearFiltersSearch,
  parseIdListParam,
  parseLensParam,
  parseTypeListParam,
} from "@/components/board/board-filter-params"
import { cn } from "@/lib/utils"
import { DEFAULT_BOARD_LENS, MAX_BOARD_SCOPE_STREAMS, MAX_BOARD_SCOPE_LABELS, type BoardLens } from "@threahq/types"

export function BoardPage() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const location = useLocation()
  const preferences = usePreferencesOptional()
  const homeLens = parseLensParam(preferences?.preferences?.boardDefaultLens ?? null)
  const defaultViewId = preferences?.preferences?.boardDefaultViewId ?? null
  const { data: boardViews, isError: boardViewsFailed } = useBoardViews(workspaceId ?? "")
  if (!workspaceId) return null
  if (location.search === "") {
    const homeReady =
      preferences?.preferences != null && (defaultViewId === null || boardViews !== undefined || boardViewsFailed)
    if (!homeReady) return null
    return <Navigate to={boardHomeHref(workspaceId, defaultViewId, boardViews, homeLens)} replace />
  }
  const lens = parseLensParam(new URLSearchParams(location.search).get(BOARD_LENS_PARAM))
  return <BoardPageInner workspaceId={workspaceId} lens={lens} />
}

const NEW_POST_BUTTON_CLASS = cn(
  "group absolute bottom-[max(1.25rem,env(safe-area-inset-bottom))] right-5 z-20",
  "flex h-14 min-w-[56px] items-center justify-end overflow-hidden rounded-surface pl-0 pr-[18px]",
  "transition-[padding,gap,background-color] duration-200 ease-out",
  "sm:hover:gap-2 sm:hover:pl-[18px]",
  "bg-gold text-gold-foreground hover:bg-gold/90",
  "shadow-[0_6px_16px_-6px_hsl(222_8%_14%/0.3),0_2px_5px_-2px_hsl(222_8%_14%/0.14)]",
  "dark:shadow-[0_8px_20px_-8px_rgb(0_0_0/0.5),0_2px_6px_-2px_rgb(0_0_0/0.3)]"
)

const NEW_TOPIC_OPEN_OPTIONS = { type: "topic" } as const

const NEW_POST_BUTTON_CONTENT = (
  <>
    <span className="hidden max-w-0 whitespace-nowrap text-[13px] font-medium opacity-0 transition-[max-width,opacity] duration-200 group-hover:max-w-[96px] group-hover:opacity-100 sm:block">
      New message
    </span>
    <ComposeIcon className="h-5 w-5 shrink-0" />
  </>
)

function selectionOf(lens: BoardLens, params: URLSearchParams): BoardFeedSelection {
  return {
    lens,
    scopeStreamIds: parseIdListParam(params.get(BOARD_SCOPE_PARAM)).slice(0, MAX_BOARD_SCOPE_STREAMS),
    excludeStreamIds: parseIdListParam(params.get(BOARD_EXCLUDE_SCOPE_PARAM)).slice(0, MAX_BOARD_SCOPE_STREAMS),
    scopeStreamTypes: parseTypeListParam(params.get(BOARD_TYPE_PARAM)),
    excludeStreamTypes: parseTypeListParam(params.get(BOARD_EXCLUDE_TYPE_PARAM)),
    scopeLabelIds: parseIdListParam(params.get(BOARD_LABEL_PARAM)).slice(0, MAX_BOARD_SCOPE_LABELS),
    excludeLabelIds: parseIdListParam(params.get(BOARD_EXCLUDE_LABEL_PARAM)).slice(0, MAX_BOARD_SCOPE_LABELS),
    showArchived: params.get(BOARD_ARCHIVED_PARAM) === BOARD_ARCHIVED_ON,
    unreadOnly: params.get(BOARD_UNREAD_PARAM) === BOARD_UNREAD_ON,
    draftsOnly: params.get(BOARD_DRAFTS_PARAM) === BOARD_DRAFTS_ON,
  }
}

function BoardPageInner({ workspaceId, lens }: { workspaceId: string; lens: BoardLens }) {
  const [searchParams] = useSearchParams()
  const selection = selectionOf(lens, searchParams)
  const feedRef = useRef<BoardFeedHandle>(null)

  const navigate = useNavigate()
  const boardEverything = {
    pathname: `/w/${workspaceId}/board`,
    search: clearFiltersSearch(searchParams.toString()),
  }
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      clearTimeout(flashTimerRef.current ?? undefined)
      setBoardFlash(null)
    },
    []
  )

  const currentViewSurfacesOwnPost = !narrowsBoardFeed(selection)
  useState(() => {
    if (takePostedWhileAway() && currentViewSurfacesOwnPost) {
      clearBoardPlace(workspaceId, boardViewKey("page", selection))
    }
  })
  const handlePosted = (conversationId?: string) => {
    if (currentViewSurfacesOwnPost) {
      feedRef.current?.scrollToTop()
    } else {
      const everything = selectionOf(DEFAULT_BOARD_LENS, new URLSearchParams(boardEverything.search))
      clearBoardPlace(workspaceId, boardViewKey("page", everything))
      navigate(boardEverything)
    }
    if (conversationId) {
      setBoardFlash(conversationId)
      clearTimeout(flashTimerRef.current ?? undefined)
      flashTimerRef.current = setTimeout(() => setBoardFlash(null), 1600)
    }
  }

  const handlePostedRef = useRef(handlePosted)
  handlePostedRef.current = handlePosted
  useEffect(() => registerComposeOnPosted((conversationId) => handlePostedRef.current(conversationId)), [])

  const newMessage = useNewMessage(workspaceId)

  return (
    <div className="flex h-full flex-col">
      <BoardHeader workspaceId={workspaceId} />
      <BoardFeed ref={feedRef} workspaceId={workspaceId} selection={selection} clearFiltersTo={boardEverything}>
        <Link
          to={newMessage.href}
          onClick={() => newMessage.prefill(NEW_TOPIC_OPEN_OPTIONS)}
          aria-label="New message"
          className={NEW_POST_BUTTON_CLASS}
        >
          {NEW_POST_BUTTON_CONTENT}
        </Link>
      </BoardFeed>
    </div>
  )
}
