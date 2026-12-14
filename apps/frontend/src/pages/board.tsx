import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import type { VirtualizerHandle } from "virtua"
import { AlertCircle, LayoutGrid, PenLine } from "lucide-react"
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom"
import { Button, buttonVariants } from "@/components/ui/button"
import { PagePaneHeader } from "@/components/panes"
import { usePreferencesOptional, useRevealReady } from "@/contexts"
import { resolveStreamName } from "@/lib/streams"
import { localStartOfDayMs } from "@/lib/dates"
import {
  useWorkspaceStreams,
  useWorkspaceUsers,
  useWorkspaceDmPeers,
  useWorkspaceLabelAssignments,
  useWorkspaceUnreadState,
} from "@/stores/workspace-store"
import { useStableBoardView, type BoardViewFilter, type BoardViewPost } from "@/hooks/use-stable-board-view"
import { selectLabeledStreamIds } from "@/hooks/use-labels"
import { useBoardStreamSubscriptions } from "@/hooks/use-board-stream-subscriptions"
import { useWorkspaceConversations, useBoardExclusions } from "@/hooks/use-conversations"
import { useBoardHiddenConversations, useBoardMutedStreamIds } from "@/stores/board-exclusions-store"
import { useBoardRailsReady } from "@/hooks/use-board-card-messages"
import { useBoardRevealLatch } from "@/hooks/use-board-reveal-latch"
import { closeAllRevealWindows } from "@/hooks/board-reveal-windows"
import {
  useConversationGraph,
  useConversationGraphReady,
  useStreamStructuralIndex,
  collectBranchThreadStreamIds,
} from "@/hooks/use-conversation-graph"
import {
  useBoardDraftsReady,
  useBoardCheckedOutDraftScopes,
  useBoardDraftPayloadScopes,
  useBoardSubtopicDraftIndex,
} from "@/hooks/use-scope-draft-preview"
import { parseBoardDraftKey } from "@/lib/board/draft-keys"
import { SKELETON_DELAY_MS, useCoordinatedPhase } from "@/contexts/coordinated-loading-context"
import { FloatingComposerAnchorProvider, FLOATING_COMPOSER_HEIGHT_VAR } from "@/components/composer"
import { BoardCard, BoardCardSkeleton } from "@/components/board/board-card"
import { BoardFeedList } from "@/components/board/board-feed-list"
import { useNewMessage } from "@/components/composer/new-message-composer"
import { FeedRowHoldContext, FeedRowKeyContext, useFeedRowHolds } from "@/components/board/feed-row-hold"
import { BoardNewPostsPill } from "@/components/board/board-new-posts-pill"
import { BoardRemovedCard } from "@/components/board/board-removed-card"
import { registerComposeOnPosted } from "@/stores/compose-overlay-store"
import { setBoardFlash } from "@/stores/board-flash-store"
import { useBoardBackfillPrimed } from "@/stores/conversation-messages-store"
import { resetBoardUnreadLatches } from "@/stores/board-unread-latch-store"
import { boardHomeHref } from "@/components/board/board-saved-views"
import { useBoardViews } from "@/hooks/use-board-views"
import { isBoardFiltered } from "@/lib/board/filter-state"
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
import {
  MAX_BOARD_SCOPE_STREAMS,
  MAX_BOARD_SCOPE_LABELS,
  type BoardLens,
  type ConversationWithStaleness,
} from "@threahq/types"

const EMPTY_CLEARED_UNREAD: ReadonlySet<string> = new Set()

const REVEAL_PREWARM_CARDS = 12

const SEED_COMMIT_TIMEOUT_MS = SKELETON_DELAY_MS * 2

const LENS_EMPTY_COPY: Record<BoardLens, { title: string; body: string }> = {
  all: {
    title: "Nothing on the board yet",
    body: "As your conversations build up, the topics worth returning to surface here, newest activity first.",
  },
  mine: {
    title: "Nothing here for you yet",
    body: "Conversations you start, join, or get mentioned in surface here — the slice of the board that's yours.",
  },
}

const SCOPED_EMPTY_COPY = {
  title: "Nothing here right now",
  body: "No conversations match the current filters.",
}

function recencyBucket(activityMs: number, nowMs: number): string {
  const daysAgo = Math.round(
    (localStartOfDayMs(new Date(nowMs)) - localStartOfDayMs(new Date(activityMs))) / 86_400_000
  )
  if (daysAgo <= 0) return "Today"
  if (daysAgo === 1) return "Yesterday"
  if (daysAgo <= 6) return "Earlier this week"
  if (daysAgo <= 30) return "This month"
  return "Older"
}

interface BoardSection {
  label: string
  posts: BoardViewPost[]
}

function groupByRecency(posts: BoardViewPost[], activityById: Map<string, number>, nowMs: number): BoardSection[] {
  const sections: BoardSection[] = []
  for (const post of posts) {
    const ms = activityById.get(post.conversation.id) ?? Date.parse(post.conversation.lastActivityAt)
    const label = recencyBucket(ms, nowMs)
    const last = sections[sections.length - 1]
    if (last?.label === label) last.posts.push(post)
    else sections.push({ label, posts: [post] })
  }
  return sections
}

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
  "flex h-14 min-w-[56px] items-center justify-end overflow-hidden rounded-2xl pl-0 pr-[18px]",
  "transition-[padding,gap,background-color] duration-200 ease-out",
  "sm:hover:gap-2 sm:hover:pl-[18px]",
  "bg-primary text-primary-foreground hover:bg-primary/90",
  "shadow-[0_6px_16px_-6px_hsl(28_30%_22%/0.3),0_2px_5px_-2px_hsl(28_30%_22%/0.14)]",
  "dark:shadow-[0_8px_20px_-8px_rgb(0_0_0/0.5),0_2px_6px_-2px_rgb(0_0_0/0.3)]"
)

const NEW_TOPIC_OPEN_OPTIONS = { type: "topic" } as const

const NEW_POST_BUTTON_CONTENT = (
  <>
    <span className="hidden max-w-0 whitespace-nowrap text-[13px] font-medium opacity-0 transition-[max-width,opacity] duration-200 group-hover:max-w-[96px] group-hover:opacity-100 sm:block">
      New message
    </span>
    <PenLine className="h-5 w-5 shrink-0" />
  </>
)

function BoardPageInner({ workspaceId, lens }: { workspaceId: string; lens: BoardLens }) {
  const [searchParams] = useSearchParams()
  const scopeParam = searchParams.get(BOARD_SCOPE_PARAM) ?? ""
  const scopeStreamIds = useMemo(() => parseIdListParam(scopeParam).slice(0, MAX_BOARD_SCOPE_STREAMS), [scopeParam])
  const excludeScopeParam = searchParams.get(BOARD_EXCLUDE_SCOPE_PARAM) ?? ""
  const excludeStreamIds = useMemo(
    () => parseIdListParam(excludeScopeParam).slice(0, MAX_BOARD_SCOPE_STREAMS),
    [excludeScopeParam]
  )
  const typeParam = searchParams.get(BOARD_TYPE_PARAM) ?? ""
  const scopeStreamTypes = useMemo(() => parseTypeListParam(typeParam), [typeParam])
  const excludeTypeParam = searchParams.get(BOARD_EXCLUDE_TYPE_PARAM) ?? ""
  const excludeStreamTypes = useMemo(() => parseTypeListParam(excludeTypeParam), [excludeTypeParam])
  const labelParam = searchParams.get(BOARD_LABEL_PARAM) ?? ""
  const scopeLabelIds = useMemo(() => parseIdListParam(labelParam).slice(0, MAX_BOARD_SCOPE_LABELS), [labelParam])
  const excludeLabelParam = searchParams.get(BOARD_EXCLUDE_LABEL_PARAM) ?? ""
  const excludeLabelIds = useMemo(
    () => parseIdListParam(excludeLabelParam).slice(0, MAX_BOARD_SCOPE_LABELS),
    [excludeLabelParam]
  )
  const showArchived = searchParams.get(BOARD_ARCHIVED_PARAM) === BOARD_ARCHIVED_ON
  const unreadOnly = searchParams.get(BOARD_UNREAD_PARAM) === BOARD_UNREAD_ON
  const unreadState = useWorkspaceUnreadState(workspaceId)
  const mutedStreamIds = useBoardMutedStreamIds(workspaceId)
  const liveUnreadStreamIds = useMemo(() => {
    if (!unreadOnly || !unreadState) return null
    const ids = new Set<string>()
    for (const [streamId, count] of Object.entries(unreadState.unreadCounts)) {
      if (count > 0 && !mutedStreamIds.has(streamId)) ids.add(streamId)
    }
    return ids
  }, [unreadOnly, unreadState, mutedStreamIds])
  const unreadFloorRef = useRef<Set<string>>(new Set())
  const unreadFloorSnapshotRef = useRef<ReadonlySet<string> | null>(null)
  const [clearedUnreadIds, setClearedUnreadIds] = useState<ReadonlySet<string>>(EMPTY_CLEARED_UNREAD)
  const unreadViewRef = useRef(unreadOnly)
  if (unreadViewRef.current !== unreadOnly) {
    unreadViewRef.current = unreadOnly
    unreadFloorRef.current = new Set()
    unreadFloorSnapshotRef.current = null
    if (clearedUnreadIds.size > 0) setClearedUnreadIds(EMPTY_CLEARED_UNREAD)
  }
  const unreadStreamIds = useMemo(() => {
    if (liveUnreadStreamIds === null) return null
    const floor = unreadFloorRef.current
    let grew = false
    for (const id of liveUnreadStreamIds) {
      if (!floor.has(id)) {
        floor.add(id)
        grew = true
      }
    }
    if (grew || unreadFloorSnapshotRef.current === null) unreadFloorSnapshotRef.current = new Set(floor)
    return unreadFloorSnapshotRef.current
  }, [liveUnreadStreamIds])
  const clearUnreadCard = useCallback((conversationId: string) => {
    setClearedUnreadIds((prev) => new Set(prev).add(conversationId))
  }, [])
  const scopeKey = useMemo(() => [...scopeStreamIds].sort().join(","), [scopeStreamIds])
  const excludeScopeKey = useMemo(() => [...excludeStreamIds].sort().join(","), [excludeStreamIds])
  const typeKey = useMemo(() => [...scopeStreamTypes].sort().join(","), [scopeStreamTypes])
  const excludeTypeKey = useMemo(() => [...excludeStreamTypes].sort().join(","), [excludeStreamTypes])
  const labelKey = useMemo(() => [...scopeLabelIds].sort().join(","), [scopeLabelIds])
  const excludeLabelKey = useMemo(() => [...excludeLabelIds].sort().join(","), [excludeLabelIds])

  const labelAssignments = useWorkspaceLabelAssignments(workspaceId)
  const labelStreamIds = useMemo(
    () => selectLabeledStreamIds(labelAssignments, scopeLabelIds),
    [labelAssignments, scopeLabelIds]
  )
  const excludeLabelStreamIds = useMemo(
    () => selectLabeledStreamIds(labelAssignments, excludeLabelIds),
    [labelAssignments, excludeLabelIds]
  )

  const streams = useWorkspaceStreams(workspaceId)
  const archivedRootSignature = useMemo(() => {
    const ids: string[] = []
    for (const stream of streams) if (stream.archivedAt) ids.push(stream.id)
    return ids.sort().join(",")
  }, [streams])
  const archivedRootIds = useMemo(
    () => new Set<string>(archivedRootSignature ? archivedRootSignature.split(",") : []),
    [archivedRootSignature]
  )

  const draftsOnly = searchParams.get(BOARD_DRAFTS_PARAM) === BOARD_DRAFTS_ON
  const subtopicDraftIndex = useBoardSubtopicDraftIndex(workspaceId)
  const checkedOutDraftScopes = useBoardCheckedOutDraftScopes(workspaceId)
  const payloadDraftScopes = useBoardDraftPayloadScopes(workspaceId)
  const draftConversationSignature = useMemo(() => {
    const ids = new Set<string>()
    for (const scope of [...payloadDraftScopes, ...checkedOutDraftScopes]) {
      const parsed = parseBoardDraftKey(scope)
      if (parsed && (parsed.kind === "reply" || parsed.kind === "branch-reply")) ids.add(parsed.conversationId)
    }
    return [...ids].sort().join(",")
  }, [payloadDraftScopes, checkedOutDraftScopes])
  const draftConversationIds = useMemo(
    () => new Set<string>(draftConversationSignature ? draftConversationSignature.split(",") : []),
    [draftConversationSignature]
  )
  const subtopicMessageSignature = useMemo(() => {
    const ids = new Set<string>(subtopicDraftIndex.keys())
    for (const scope of [...payloadDraftScopes, ...checkedOutDraftScopes]) {
      const parsed = parseBoardDraftKey(scope)
      if (parsed?.kind === "subtopic") ids.add(parsed.messageId)
    }
    return [...ids].sort().join(",")
  }, [subtopicDraftIndex, payloadDraftScopes, checkedOutDraftScopes])
  const subtopicDraftMessageIds = useMemo(
    () => new Set<string>(subtopicMessageSignature ? subtopicMessageSignature.split(",") : []),
    [subtopicMessageSignature]
  )

  const filter = useMemo<BoardViewFilter>(
    () => ({
      lens,
      scope: scopeStreamIds.length > 0 ? { key: scopeKey, ids: new Set(scopeStreamIds) } : null,
      types: scopeStreamTypes.length > 0 ? { key: typeKey, ids: new Set(scopeStreamTypes) } : null,
      excludeStreams: excludeStreamIds.length > 0 ? { key: excludeScopeKey, ids: new Set(excludeStreamIds) } : null,
      excludeTypes: excludeStreamTypes.length > 0 ? { key: excludeTypeKey, ids: new Set(excludeStreamTypes) } : null,
      labels: labelStreamIds ? { key: labelKey, streamIds: labelStreamIds } : null,
      excludeLabels: excludeLabelStreamIds ? { key: excludeLabelKey, streamIds: excludeLabelStreamIds } : null,
      unread: unreadStreamIds
        ? { key: BOARD_UNREAD_ON, streamIds: unreadStreamIds, clearedConversationIds: clearedUnreadIds }
        : null,
      drafts: draftsOnly
        ? {
            key: BOARD_DRAFTS_ON,
            conversationIds: draftConversationIds,
            subtopicMessageIds: subtopicDraftMessageIds,
          }
        : null,
      showArchived,
      archivedRootIds,
    }),
    [
      lens,
      scopeKey,
      scopeStreamIds,
      typeKey,
      scopeStreamTypes,
      excludeScopeKey,
      excludeStreamIds,
      excludeTypeKey,
      excludeStreamTypes,
      labelKey,
      labelStreamIds,
      excludeLabelKey,
      excludeLabelStreamIds,
      unreadStreamIds,
      clearedUnreadIds,
      draftsOnly,
      draftConversationIds,
      subtopicDraftMessageIds,
      showArchived,
      archivedRootIds,
    ]
  )

  const { data, isLoading, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } =
    useWorkspaceConversations(workspaceId, {
      lens,
      streams: scopeStreamIds,
      types: scopeStreamTypes,
      excludeStreams: excludeStreamIds,
      excludeTypes: excludeStreamTypes,
      labels: scopeLabelIds,
      excludeLabels: excludeLabelIds,
      showArchived,
      limit: 50,
    })

  useBoardExclusions(workspaceId)
  const hidden = useBoardHiddenConversations(workspaceId)
  const muted = useBoardMutedStreamIds(workspaceId)
  const exclusions = useMemo(
    () => ({ hidden, muted, muteActive: scopeStreamIds.length === 0 }),
    [hidden, muted, scopeStreamIds.length]
  )
  const [seedTimedOut, setSeedTimedOut] = useState(false)
  const seedWorkspaceRef = useRef(workspaceId)
  const visitRef = useRef(false)
  if (!visitRef.current) {
    visitRef.current = true
    resetBoardUnreadLatches()
  }
  let timedOut = seedTimedOut
  if (seedWorkspaceRef.current !== workspaceId) {
    seedWorkspaceRef.current = workspaceId
    resetBoardUnreadLatches()
    timedOut = false
    if (seedTimedOut) setSeedTimedOut(false)
  }
  useEffect(() => {
    const timer = setTimeout(() => setSeedTimedOut(true), SEED_COMMIT_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [workspaceId])
  const newestSeedPost = data?.pages[0]?.posts[0]
  const newestSeedId = newestSeedPost?.conversation.id ?? null
  const newestSeedActivityMs = newestSeedPost ? Date.parse(newestSeedPost.conversation.lastActivityAt) : null
  const seedSettled = !isLoading || timedOut
  const seed = useMemo(
    () => ({
      settled: seedSettled,
      newest:
        timedOut || newestSeedId === null || newestSeedActivityMs === null
          ? null
          : { id: newestSeedId, activityMs: newestSeedActivityMs },
    }),
    [seedSettled, timedOut, newestSeedId, newestSeedActivityMs]
  )
  const {
    posts,
    activityById,
    newCount,
    commit,
    isLoading: viewLoading,
    hasRawPosts,
    removedIds,
    removedSuccessorById,
    draftResolvedIds,
  } = useStableBoardView(workspaceId, filter, exclusions, seed)
  const seedPending = !hasRawPosts && (data?.pages.some((page) => page.posts.length > 0) ?? false) && posts.length === 0
  useBoardStreamSubscriptions(posts)
  const conversationGraph = useConversationGraph(workspaceId)
  const structuralIndex = useStreamStructuralIndex(workspaceId)
  const prewarmConversationIds = useMemo(
    () => posts.slice(0, REVEAL_PREWARM_CARDS).map((post) => post.conversation.id),
    [posts]
  )
  const prewarmStreamIds = useMemo(() => {
    const set = new Set<string>()
    for (const post of posts.slice(0, REVEAL_PREWARM_CARDS)) {
      set.add(post.conversation.streamId)
      for (const id of post.streamIds ?? []) set.add(id)
      for (const id of collectBranchThreadStreamIds({
        conversationId: post.conversation.id,
        memberMessageIds: post.conversation.messageIds,
        index: structuralIndex,
        graph: conversationGraph,
      })) {
        set.add(id)
      }
    }
    return [...set].sort()
  }, [posts, structuralIndex, conversationGraph])
  const railsReady = useBoardRailsReady(workspaceId, prewarmStreamIds)
  const graphReady = useConversationGraphReady(workspaceId)
  const draftsReady = useBoardDraftsReady(workspaceId)
  const backfillPrimed = useBoardBackfillPrimed(workspaceId, prewarmConversationIds)
  const revealReady = useBoardRevealLatch(
    railsReady && graphReady && draftsReady && backfillPrimed,
    posts.length > 0,
    workspaceId
  )
  const holding = posts.length > 0 && !revealReady
  const loading = isLoading || viewLoading || seedPending || holding
  const skeletonVisible = useCoordinatedPhase({ isLoading: loading, isReady: !loading }) === "skeleton"
  const users = useWorkspaceUsers(workspaceId)
  const dmPeers = useWorkspaceDmPeers(workspaceId)
  const streamById = useMemo(() => new Map(streams.map((s) => [s.id, s])), [streams])
  const dmPeerByStreamId = useMemo(() => new Map(dmPeers.map((p) => [p.streamId, p.userId])), [dmPeers])
  const sections = useMemo(() => groupByRecency(posts, activityById, Date.now()), [posts, activityById])

  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<VirtualizerHandle | null>(null)
  const registerScroller = useCallback((node: HTMLDivElement | null) => {
    scrollerRef.current = node
  }, [])

  const [composerEl, setComposerEl] = useState<HTMLDivElement | null>(null)
  const [startMargin, setStartMargin] = useState(0)
  useLayoutEffect(() => {
    if (!composerEl) return
    const measure = () => setStartMargin(composerEl.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(composerEl)
    return () => observer.disconnect()
  }, [composerEl])

  const resetKey = `${lens}|${scopeKey}|${typeKey}|${excludeScopeKey}|${excludeTypeKey}|${labelKey}|${excludeLabelKey}|${showArchived ? "arch" : ""}|${unreadOnly ? "unread" : ""}|${draftsOnly ? "drafts" : ""}`
  useLayoutEffect(() => {
    closeAllRevealWindows()
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0
  }, [resetKey])

  const revealNew = () => {
    closeAllRevealWindows()
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0
    commit()
  }

  const navigate = useNavigate()
  const boardEverything = {
    pathname: `/w/${workspaceId}/board`,
    search: clearFiltersSearch(searchParams.toString()),
  }
  const hasFilterParams =
    scopeStreamIds.length > 0 ||
    scopeStreamTypes.length > 0 ||
    excludeStreamIds.length > 0 ||
    excludeStreamTypes.length > 0 ||
    scopeLabelIds.length > 0 ||
    excludeLabelIds.length > 0 ||
    unreadOnly ||
    draftsOnly
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      clearTimeout(flashTimerRef.current ?? undefined)
      setBoardFlash(null)
    },
    []
  )

  const handlePosted = (conversationId?: string) => {
    const currentViewSurfacesOwnPost = !hasFilterParams
    if (currentViewSurfacesOwnPost) {
      closeAllRevealWindows()
      if (scrollerRef.current) scrollerRef.current.scrollTop = 0
    } else {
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

  const labelsFor = useCallback(
    (
      conversation: ConversationWithStaleness
    ): { contextLabel: string; streamType: string | undefined; dmPeerUserId: string | null } => {
      const streamName = resolveStreamName(conversation.streamId, { streams, users, dmPeers }, "generic")
      return {
        contextLabel: streamName ?? "Unknown stream",
        streamType: streamById.get(conversation.streamId)?.type,
        dmPeerUserId: dmPeerByStreamId.get(conversation.streamId) ?? null,
      }
    },
    [streams, users, dmPeers, streamById, dmPeerByStreamId]
  )

  let loadMoreLabel = "Load more"
  if (isFetchingNextPage) loadMoreLabel = "Loading…"
  else if (isFetchNextPageError) loadMoreLabel = "Retry"

  const showFeed = posts.length > 0 && revealReady
  type FeedRow =
    | { kind: "header"; key: string; label: string; first: boolean }
    | { kind: "card"; key: string; post: BoardViewPost }
    | { kind: "load-more"; key: string }
  const feedRows = useMemo<FeedRow[]>(() => {
    if (!showFeed) return []
    const rows: FeedRow[] = []
    sections.forEach((section, i) => {
      rows.push({ kind: "header", key: `h:${section.label}`, label: section.label, first: i === 0 })
      for (const post of section.posts) rows.push({ kind: "card", key: post.conversation.id, post })
    })
    if (hasNextPage) rows.push({ kind: "load-more", key: "load-more" })
    return rows
  }, [showFeed, sections, hasNextPage])

  const renderedRows = useMemo<ReactNode[]>(
    () =>
      feedRows.map((row) => {
        if (row.kind === "header") {
          return (
            <h2
              key={row.key}
              className={cn(
                "flex items-center gap-3 px-1 pb-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground",
                row.first ? "pt-2" : "pt-6"
              )}
            >
              <span className="shrink-0">{row.label}</span>
              <span className="h-px flex-1 bg-border" aria-hidden />
            </h2>
          )
        }
        if (row.kind === "load-more") {
          return (
            <div key={row.key} className="mt-1 flex flex-col items-center gap-1 pb-3">
              {isFetchNextPageError && <p className="text-xs text-destructive">Couldn't load more.</p>}
              <Button
                variant="ghost"
                onClick={() => fetchNextPage()}
                disabled={isFetchingNextPage}
                className="min-h-11 px-6"
              >
                {loadMoreLabel}
              </Button>
            </div>
          )
        }
        const { contextLabel, streamType, dmPeerUserId } = labelsFor(row.post.conversation)
        if (removedIds.has(row.post.conversation.id)) {
          return (
            <div key={row.key} className="pb-3">
              <BoardRemovedCard
                workspaceId={workspaceId}
                post={row.post}
                contextLabel={contextLabel}
                streamType={streamType}
                dmPeerUserId={dmPeerUserId}
                successor={removedSuccessorById.get(row.post.conversation.id) ?? null}
                emptyLabel={draftResolvedIds.has(row.post.conversation.id) ? "No longer a draft." : undefined}
              />
            </div>
          )
        }
        return (
          <FeedRowKeyContext.Provider key={row.key} value={row.key}>
            <div className="pb-3">
              <BoardCard
                workspaceId={workspaceId}
                post={row.post}
                contextLabel={contextLabel}
                streamType={streamType}
                dmPeerUserId={dmPeerUserId}
                scrollerRef={scrollerRef}
                listRef={listRef}
                onClearUnread={unreadOnly ? () => clearUnreadCard(row.post.conversation.id) : undefined}
              />
            </div>
          </FeedRowKeyContext.Provider>
        )
      }),
    [
      feedRows,
      labelsFor,
      removedIds,
      removedSuccessorById,
      draftResolvedIds,
      isFetchNextPageError,
      isFetchingNextPage,
      fetchNextPage,
      loadMoreLabel,
      workspaceId,
      unreadOnly,
      clearUnreadCard,
    ]
  )

  const newMessage = useNewMessage(workspaceId)

  const { held: heldRows, hold: holdFeedRow } = useFeedRowHolds()
  const keepMounted = useMemo(
    () => feedRows.flatMap((row, index) => (heldRows.has(row.key) ? [index] : [])),
    [feedRows, heldRows]
  )

  let stateContent: ReactNode = null
  if (!showFeed) {
    if (isError && posts.length === 0) {
      stateContent = (
        <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
          <AlertCircle className="h-8 w-8 text-destructive" />
          <p className="text-sm font-medium">Couldn't load the board</p>
          <p className="max-w-sm text-sm text-muted-foreground">Something went wrong fetching your conversations.</p>
          <Button variant="outline" onClick={() => refetch()} className="min-h-11">
            Try again
          </Button>
        </div>
      )
    } else if (loading) {
      stateContent = skeletonVisible ? (
        <div className="flex flex-col gap-3 pt-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <BoardCardSkeleton key={i} />
          ))}
        </div>
      ) : null
    } else {
      const scoped = hasFilterParams
      const isFiltered =
        isBoardFiltered({
          lens,
          scopeStreamIds,
          scopeStreamTypes,
          scopeLabelIds,
          excludeStreamIds,
          excludeStreamTypes,
          excludeLabelIds,
        }) ||
        unreadOnly ||
        draftsOnly
      const copy = scoped ? SCOPED_EMPTY_COPY : LENS_EMPTY_COPY[lens]
      stateContent = (
        <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
          <div className="flex size-14 items-center justify-center rounded-2xl bg-primary/10 text-primary dark:bg-primary/15">
            <LayoutGrid className="h-6 w-6" />
          </div>
          <p className="text-sm font-medium">{copy.title}</p>
          <p className="max-w-sm text-sm text-muted-foreground">{copy.body}</p>
          {isFiltered && (
            <Link to={boardEverything} className={cn(buttonVariants({ variant: "outline" }), "mt-1 min-h-11")}>
              Show everything
            </Link>
          )}
        </div>
      )
    }
  }

  const [floatingAnchorEl, setFloatingAnchorEl] = useState<HTMLElement | null>(null)

  const boardColumn = (
    <div className="flex h-full flex-col">
      <PagePaneHeader
        workspaceId={workspaceId}
        icon={<LayoutGrid className="h-5 w-5 shrink-0 text-muted-foreground" />}
        title="Board"
      />
      <span className="sr-only" role="status" aria-live="polite">
        {newCount > 0 ? `${newCount} ${newCount === 1 ? "update" : "updates"} available` : ""}
      </span>
      <div ref={setFloatingAnchorEl} className="relative flex-1 overflow-hidden">
        {newCount > 0 && <BoardNewPostsPill count={newCount} onReveal={revealNew} scrollerRef={scrollerRef} />}
        <FloatingComposerAnchorProvider el={floatingAnchorEl}>
          <div
            ref={registerScroller}
            data-board-scroll-viewport
            data-pane-landing
            tabIndex={-1}
            className="h-full [scrollbar-gutter:stable] overflow-y-auto overflow-x-hidden overscroll-y-contain outline-none"
            style={{ overflowAnchor: "none" }}
          >
            <main
              data-editor-zone="main"
              className="mx-auto w-full max-w-[800px] px-2 sm:px-4"
              style={{ paddingBottom: `var(${FLOATING_COMPOSER_HEIGHT_VAR}, 0px)` }}
            >
              <div ref={setComposerEl} className="pt-3" />
              {showFeed ? (
                <FeedRowHoldContext.Provider value={holdFeedRow}>
                  <BoardFeedList
                    scrollRef={scrollerRef}
                    listRef={listRef}
                    startMargin={startMargin}
                    keepMounted={keepMounted}
                  >
                    {renderedRows}
                  </BoardFeedList>
                </FeedRowHoldContext.Provider>
              ) : (
                stateContent
              )}
            </main>
          </div>
        </FloatingComposerAnchorProvider>
        {newMessage.href ? (
          <Link
            to={newMessage.href}
            onClick={() => newMessage.prefill(NEW_TOPIC_OPEN_OPTIONS)}
            aria-label="New message"
            className={NEW_POST_BUTTON_CLASS}
          >
            {NEW_POST_BUTTON_CONTENT}
          </Link>
        ) : (
          <button
            type="button"
            onClick={() => newMessage.open(NEW_TOPIC_OPEN_OPTIONS)}
            aria-label="New message"
            className={NEW_POST_BUTTON_CLASS}
          >
            {NEW_POST_BUTTON_CONTENT}
          </button>
        )}
      </div>
    </div>
  )

  useRevealReady(!loading)
  return boardColumn
}
